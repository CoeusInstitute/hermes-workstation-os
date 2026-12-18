// The active profile owns data. A named profile normally shares the install's tools and source.
import { execSync } from 'node:child_process'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'

export function installation(config = execSync('hermes config path', {
  encoding: 'utf8', timeout: 20000, stdio: ['ignore', 'pipe', 'pipe']
}).trim(), env = process.env) {
  if (!isAbsolute(config) || basename(config) !== 'config.yaml') throw new Error('Invalid hermes config path')
  const profile = dirname(config)
  const requested = env.HERMES_HOME?.trim()
  if (requested && resolve(requested).toLowerCase() !== resolve(profile).toLowerCase()) {
    throw new Error('HERMES_HOME and hermes config path disagree')
  }
  const home = basename(dirname(profile)).toLowerCase() === 'profiles' ? resolve(profile, '../..') : profile
  const checkout = env.HERMES_WORKSTATION_CHECKOUT?.trim() || join(home, 'hermes-agent')
  if (!isAbsolute(checkout)) throw new Error('Checkout must be an absolute path')
  return { home, checkout, profile }
}
