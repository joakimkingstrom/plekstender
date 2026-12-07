// The app's own copy of Play: the web app as built in frontend/ (npm run build there), copied to
// play/, which electron-builder puts in the app's resources. Its api-version.json says which API
// it was built for (src/bundled.ts).
import { cpSync, existsSync, rmSync } from 'node:fs'

const built = '../../frontend/dist'
if (!existsSync(`${built}/index.html`) || !existsSync(`${built}/api-version.json`)) {
  console.error('Build Play first: in frontend/, npm ci and npm run build.')
  process.exit(1)
}
rmSync('play', { recursive: true, force: true })
cpSync(built, 'play', { recursive: true })
console.log('Play copied into play/.')
