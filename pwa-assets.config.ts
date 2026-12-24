import { defineConfig, minimal2023Preset as preset } from '@vite-pwa/assets-generator/config'

// Icônes de l'app installée, tirées du favicon : `pnpm icons`, seulement si le favicon change.
export default defineConfig({
  headLinkOptions: { preset: '2023' },
  preset: {
    ...preset,
    maskable: { ...preset.maskable, resizeOptions: { background: '#0f5666' } },
    apple: { ...preset.apple, resizeOptions: { background: '#0f5666' } },
  },
  images: ['public/favicon.svg'],
})
