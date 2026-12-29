// CycleStop CycleKit 开源桌面端本地未签名目录打包配置（unsigned unpacked dir only）。
// 仅产出本地可检视的未签名目录产物，不执行签名、公证、上传或正式发版。
module.exports = {
  appId: 'cn.cyclestop.cyclekit.desktop',
  productName: 'CycleStop',
  asar: true,
  directories: { output: '../../dist/desktop' },
  files: ['out/**/*', 'package.json'],
  extraResources: [
    { from: '../../dist/native', to: 'native', filter: ['*.node', 'package-manifest.json'] },
    { from: '../../config/cyclekit-runtime.json', to: 'config/cyclekit-runtime.json' },
    { from: '../../LICENSE', to: 'licenses/LICENSE' },
    { from: '../../NOTICE', to: 'licenses/NOTICE' },
    { from: '../../THIRD_PARTY_NOTICES.generated.txt', to: 'licenses/THIRD_PARTY_NOTICES.generated.txt' },
    { from: 'node_modules/electron/dist/LICENSE', to: 'LICENSE.electron.txt' },
    { from: 'node_modules/electron/dist/LICENSES.chromium.html', to: 'LICENSES.chromium.html' }
  ],
  mac: {
    target: [{ target: 'dir', arch: ['arm64'] }],
    category: 'public.app-category.healthcare-fitness',
    identity: null,
    hardenedRuntime: false,
    gatekeeperAssess: false,
    notarize: false,
    extendInfo: {
      NSBluetoothAlwaysUsageDescription: '连接骑行台及心率、功率计、踏频蓝牙传感器。',
      NSBluetoothPeripheralUsageDescription: '连接骑行台及心率、功率计、踏频蓝牙传感器。'
    }
  },
  win: {
    target: [{ target: 'dir', arch: ['x64'] }],
    signExecutable: false
  },
  linux: {
    target: [{ target: 'dir', arch: ['x64'] }]
  },
  publish: null
}
