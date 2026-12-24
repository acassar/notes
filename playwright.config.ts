import { defineConfig, devices } from '@playwright/test'

const PORT = 4173

export default defineConfig({
  testDir: 'e2e',
  fullyParallel: true,
  use: {
    baseURL: `http://localhost:${PORT}`,
    locale: 'fr-FR',
    trace: 'retain-on-failure',
    // Pour utiliser un Chrome déjà installé plutôt que celui de Playwright.
    launchOptions: { executablePath: process.env.CHROME_PATH },
  },
  webServer: { command: `vite preview --port ${PORT} --strictPort`, port: PORT },
  projects: [
    { name: 'ordinateur', use: { ...devices['Desktop Chrome'] }, testIgnore: /phone\.spec/ },
    { name: 'téléphone', use: { ...devices['Pixel 7'] }, testMatch: /phone\.spec/ },
  ],
})
