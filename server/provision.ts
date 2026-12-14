import { directory, provision } from './access.ts'

if (!process.stdout.isTTY) throw new Error('Owner setup requires an interactive terminal.')
const token = await provision(directory(), process.argv[2] === '--reset')
if (token) {
  console.log('Save this owner Token in your password manager. It will not be displayed again:')
  process.stdout.write(`${token}\n`)
} else {
  console.log('Owner already configured. Existing Token and preferences were preserved.')
}
