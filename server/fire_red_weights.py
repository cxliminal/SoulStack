"""Load the two pinned FireRedASR2 ONNX files into MLX without re-quantization.

The installer and speech status verify the full file digests. This reader only
uses numeric initializers, layer names and CMVN metadata from that exact export.
It never executes an ONNX graph, follows external tensors, or writes conversions.
"""
import mmap
import struct
from math import prod

import mlx.core as mx
import numpy as np


# Protobuf fields needed by this export. Operate on offsets so the 800 MB
# encoder does not get copied while traversing its graph.
def _integer(buf, offset, end):
    value = 0
    for shift in range(0, 70, 7):
        if offset >= end:
            break
        byte = buf[offset]
        offset += 1
        value |= (byte & 127) << shift
        if byte < 128:
            return value, offset
    raise ValueError("Invalid varint")


def _fields(buf, span):
    offset, end = span
    while offset < end:
        header, offset = _integer(buf, offset, end)
        tag, wire = header >> 3, header & 7
        if wire == 0:
            value, offset = _integer(buf, offset, end)
            yield tag, value
            continue
        if wire == 2:
            size, offset = _integer(buf, offset, end)
        elif wire in (1, 5):
            size = 8 if wire == 1 else 4
        else:
            raise ValueError("Invalid wire type")
        if offset + size > end:
            raise ValueError("Truncated field")
        yield tag, (offset, offset + size)
        offset += size


def _text(buf, span):
    return buf[slice(*span)].decode("utf-8")


def _index(buf):
    model = (0, len(buf))
    graph = next(span for tag, span in _fields(buf, model) if tag == 7)
    meta, names, tensors, scalars = {}, {}, {}, {}
    for tag, span in _fields(buf, model):
        if tag == 14:  # ModelProto.metadata_props
            values = dict(_fields(buf, span))
            key = _text(buf, values[1])
            if key in ("cmvn_mean", "cmvn_inv_stddev"):
                meta[key] = np.fromstring(_text(buf, values[2]), sep=",", dtype=np.float32)
    for tag, span in _fields(buf, graph):
        if tag == 1:  # NodeProto, only to find the initializer for each linear layer
            fields = list(_fields(buf, span))
            node = dict(fields)
            if _text(buf, node[4]) == "MatMulInteger":
                name = _text(buf, node[3]).split("/MatMul")[0].lstrip("/")
                inputs = [val for key, val in fields if key == 1]
                names[_text(buf, inputs[1])] = name.replace("/", ".").replace(".net.net.", ".net.")
        elif tag == 5:  # TensorProto
            fields = list(_fields(buf, span))
            tensor = dict(fields)
            name = _text(buf, tensor[8])
            dtype = tensor[2]
            if name.endswith("_zero_point"):
                value = _integer(buf, *tensor[5])[0] & 255
                scalars[name] = value - 256 if dtype == 3 and value >= 128 else value
            elif name.endswith("_scale"):
                scalars[name] = struct.unpack_from("<f", buf, tensor[4][0])[0]
            elif dtype in (1, 2, 3) and 9 in tensor:
                shape = tuple(v for k, v in fields if k == 1)
                tensors[name] = dtype, shape, tensor[9]
    return meta, names, tensors, scalars


def _packed(data, zero, scale):
    # ONNX has a per-tensor scale. MLX expects unsigned lanes with an affine
    # transform repeated for each group of 32, including the 608-wide input.
    if data.dtype == np.int8:
        data = np.bitwise_xor(data.view(np.uint8), 128)
        zero += 128
    rows, cols = data.shape
    weight = mx.array(np.ascontiguousarray(data).view(np.uint32))
    scales = mx.full((rows, cols // 32), scale, dtype=mx.float16)
    biases = mx.full((rows, cols // 32), -zero * scale, dtype=mx.float16)
    mx.eval(weight, scales, biases)
    return weight, scales, biases


class Weights:
    def __init__(self, path):
        self.quant, self.val = {}, {}
        with path.open("rb") as f, mmap.mmap(f.fileno(), 0, access=mmap.ACCESS_READ) as buf:
            self._read(buf)
        mx.eval(list(self.val.values()))

    def _read(self, buf):
        self.meta, names, tensors, scalars = _index(buf)
        for name, (dtype, shape, (start, end)) in tensors.items():
            kind = np.dtype({1: "<f4", 2: "u1", 3: "i1"}[dtype])
            if prod(shape) * kind.itemsize != end - start:
                raise ValueError("Invalid tensor")
            data = np.frombuffer(buf, dtype=kind, count=prod(shape), offset=start).reshape(shape)
            if dtype == 1:
                self.val[name] = mx.array(data.astype(np.float16))
                continue
            base = name.removesuffix("_quantized")
            zero, scale = scalars[base + "_zero_point"], scalars[base + "_scale"]
            if name in names:
                self.quant[names[name]] = _packed(data.T, zero, scale)
            elif "pointwise_conv" in name:
                self.quant[base.removesuffix(".weight")] = _packed(data[:, :, 0], zero, scale)
            else:
                if "depthwise_conv" in name:
                    data = data.transpose(0, 2, 1)
                if "input_preprocessor.conv" in name:
                    data = data.transpose(0, 2, 3, 1)
                self.val[base] = mx.array(((data.astype(np.float32) - zero) * scale).astype(np.float16))

    def norm(self, x, key):
        return mx.fast.layer_norm(x, self.val[key + ".weight"], self.val[key + ".bias"], 1e-5)

    def linear(self, x, key, bias=None):
        y = mx.quantized_matmul(x, *self.quant[key], transpose=True, group_size=32, bits=8)
        extra = self.val.get((bias or key) + ".bias")
        return y + extra if extra is not None else y
