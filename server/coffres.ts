/** Ouvre un coffre à quelqu'un d'autre (`ajouter Camille`), ou montre ceux qui existent (`liste`). */
import { GuestVaults } from './guests.ts'
import { connectionLink } from './link.ts'

const [command, ...words] = process.argv.slice(2)
const name = words.join(' ').trim()
const vaults = new GuestVaults(process.env.DATA_DIR || './data')

function stop(message: string): never {
  console.error(message)
  process.exit(1)
}

if (command === 'ajouter' && name) {
  const token = await vaults.add(name).catch((error: Error) => stop(error.message))
  console.log(`Coffre ouvert pour ${name}. Son lien de connexion, qui ne sera plus affiché :\n`)
  console.log(connectionLink(token))
} else if (command === 'liste') {
  const list = await vaults.list()
  if (!list.length) console.log('Aucun autre coffre que le tien.')
  for (const { name: owner, folder, saved } of list) {
    const state = saved
      ? `${(saved.bytes / 1024 / 1024).toFixed(1)} Mo, modifié le ${saved.at.toLocaleDateString('fr')}`
      : 'encore vide'
    console.log(`${owner} : ${state}\n  ${folder}`)
  }
} else {
  stop(
    'Utilisation : node server/coffres.ts ajouter <nom>\n              node server/coffres.ts liste',
  )
}
