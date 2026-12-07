/** The exact set of files a Release must carry, per platform.
 *
 *  electron-builder puts a differential-update block map beside the Windows
 *  installer and both macOS archives, but embeds it in the Linux AppImage
 *  (the manifest then carries `blockMapSize`). electron-updater asks for
 *  `<installer url>.blockmap` when doing a differential download, so a release
 *  with the installers but without those files silently forces every user to
 *  download the whole installer again.
 */
export const platforms = ['windows', 'macos', 'linux']

const layout = {
  windows: { manifest: 'latest.yml', suffixes: ['Setup.exe'], companionBlockmaps: true },
  macos: { manifest: 'latest-mac.yml', suffixes: ['macOS.zip', 'macOS.dmg'], companionBlockmaps: true },
  linux: { manifest: 'latest-linux.yml', suffixes: ['linux.AppImage'], companionBlockmaps: false }
}

export function expectedAssets(platform, version) {
  const spec = layout[platform]
  if (!spec) throw new Error(`unknown platform ${platform}`)
  const prefix = `Mendeley-NG-${version}-`
  const installers = spec.suffixes.map((suffix) => prefix + suffix)
  return {
    manifest: spec.manifest,
    installers,
    blockmaps: spec.companionBlockmaps ? installers.map((name) => name + '.blockmap') : [],
    // An AppImage carries its block map inside the file; the yml proves it
    // with a blockMapSize field instead of a sibling .blockmap file.
    embeddedBlockMap: !spec.companionBlockmaps
  }
}
