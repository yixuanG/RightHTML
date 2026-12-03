// Entry point: styles, then the app.
import './style.css'
import './prefs.js'
import { createApp } from './app.js'

const app = createApp()
app.boot()
window.__mir = app.debug
