import { createApp } from 'vue'
import { createPinia } from 'pinia'
import { Quasar, Notify, Dialog } from 'quasar'
import 'quasar/dist/quasar.css'
import './theme.css'
import App from './App.vue'

createApp(App).use(createPinia()).use(Quasar, { plugins: { Notify, Dialog }, config: {
  brand: { primary: '#245ad4', positive: '#157455', negative: '#b43336' },
} }).mount('#app')
