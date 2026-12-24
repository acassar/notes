import { createApp } from 'vue'
import { createPinia } from 'pinia'
import '@fontsource-variable/instrument-sans'
import './styles/base.css'
import './styles/prose.css'
import App from './App.vue'
import { router } from './router'

createApp(App).use(createPinia()).use(router).mount('#app')
