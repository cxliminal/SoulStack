import { lazy } from 'react'

export function lazyRoute(load, name) {
  return lazy(async () => ({ default: (await load())[name] }))
}
