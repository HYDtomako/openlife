const { cpSync, existsSync, mkdirSync, rmSync } = require('node:fs')
const { join, resolve } = require('node:path')

exports.default = async function afterPack(context) {
  const desktopDir = resolve(__dirname, '..')
  const srcNodeModules = join(desktopDir, 'stage', 'runtime', 'node_modules')
  if (!existsSync(srcNodeModules)) {
    throw new Error('缺少 stage/runtime/node_modules，请先运行 node scripts/stage-runtime.mjs')
  }

  let resourcesDir = join(context.appOutDir, 'resources')
  if (context.electronPlatformName === 'darwin') {
    const appName = context.packager.appInfo.productFilename + '.app'
    resourcesDir = join(context.appOutDir, appName, 'Contents', 'Resources')
  }

  const destNodeModules = join(resourcesDir, 'runtime', 'node_modules')
  mkdirSync(join(resourcesDir, 'runtime'), { recursive: true })
  rmSync(destNodeModules, { recursive: true, force: true })
  cpSync(srcNodeModules, destNodeModules, { recursive: true })
  console.log('  • copied runtime node_modules  dest=' + destNodeModules)
}
