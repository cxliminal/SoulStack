import { Star, Moon, Cloud, Sparkles, Heart, Wind, Flower, Music, Feather, Sun, Orbit } from 'lucide-react'

const symbols = {
  star: Star,
  moon: Moon,
  cloud: Cloud,
  sparkles: Sparkles,
  heart: Heart,
  wind: Wind,
  flower: Flower,
  music: Music,
  feather: Feather,
  sun: Sun,
  orbit: Orbit,
}
export default Object.fromEntries(
  Object.entries(symbols).map(([key, Icon]) => [key, async () => ({ default: Icon })]),
)
