// Loaded only by the five Pixi modes. Import the no-eval implementations
// before any shader compiles, then expose only the APIs used by those modes.
// Returning Pixi's entire namespace also bundles unused loaders and parsers.
import 'pixi.js/unsafe-eval'
import { Texture } from 'pixi.js'

// The opaque white texel is a byte buffer. Its RGB values need no conversion.
Texture.WHITE.source.alphaMode = 'premultiplied-alpha'

export {
  AlphaFilter,
  Application,
  Assets,
  BlurFilter,
  BufferImageSource,
  CanvasSource,
  Color,
  ColorMatrixFilter,
  Container,
  DefaultBatcher,
  FillGradient,
  Filter,
  FilterSystem,
  Geometry,
  GlProgram,
  GlProgramData,
  Graphics,
  GraphicsContext,
  Mesh,
  MeshGeometry,
  NoiseFilter,
  Rectangle,
  RendererType,
  Shader,
  Sprite,
  Text,
  TextStyle,
  Texture,
  TexturePool,
  TilingSprite,
  UniformGroup,
  VERSION,
  compileShader,
  defaultValue,
  extractAttributesFromGlProgram,
  getUboData,
  getUniformData,
  logProgramError,
} from 'pixi.js'
