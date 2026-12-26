"""Rebuild the small WebGL depth meshes from the original zodiac plates.

Optional asset preparation only. The static application never runs Python,
fetches model weights, or sends a wallpaper to an external service. Supply a
local checkout of depth-anything/Depth-Anything-V2-Small-hf (Apache 2.0),
revision 5426e4f0f36572d16453bbda7a8389317b1bef99, with config.json,
preprocessor_config.json and model.safetensors. Requires torch, transformers,
safetensors, Pillow and numpy. Outputs little-endian vertex depths, not images.
"""
import argparse
from pathlib import Path

import torch
import torch.nn.functional as nn
from PIL import Image
from transformers import AutoImageProcessor, AutoModelForDepthEstimation


@torch.inference_mode()
def build(model_path: Path):
    root = Path(__file__).resolve().parents[1] / 'public' / 'scenes' / 'atlas'
    processor = AutoImageProcessor.from_pretrained(model_path, local_files_only=True, use_fast=False)
    model = AutoModelForDepthEstimation.from_pretrained(
        model_path, local_files_only=True, use_safetensors=True
    ).eval()
    torch.set_num_threads(4)
    for plate in sorted(root.rglob('zodiac_*.jpg')):
        with Image.open(plate) as source:
            inputs = processor(images=source, return_tensors='pt')
        depths = model(**inputs).predicted_depth
        if not torch.isfinite(depths).all():
            raise ValueError(f'{plate.name} contains non-finite depth samples')
        # Average the visibility field across each vertex catchment. The
        # regular mesh has a fixed topology in the WebGL vertex shader.
        samples = nn.adaptive_avg_pool2d(depths, (144, 256))[0]
        low, high = torch.quantile(samples, torch.tensor([.005, .995]))
        if high <= low:
            raise ValueError(f'{plate.name} has zero depth range')
        normalized = ((samples - low) / (high - low)).clamp(0, 1)
        geometry = (normalized * 65535).round().numpy().astype('<u2')
        target = plate.with_suffix('.bin')
        target.write_bytes(geometry.tobytes())
        print(target.name, geometry.shape, 'depth spread', round(normalized.std().item(), 3), flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('model_directory', type=Path)
    build(parser.parse_args().model_directory)
