import type {UserConfig} from 'tsdown'

const config: UserConfig = {
  entry: 'src/index.ts',
  dts: {generator: 'oxc'},
  platform: 'neutral',
  target: 'es2024',
  sourcemap: false
}

export default config
