/// <reference types="vite/client" />

import type { HhcApi } from '@shared/api'

declare global {
  interface Window {
    hhc: HhcApi
  }
}

export {}
