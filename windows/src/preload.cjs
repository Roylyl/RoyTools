const {contextBridge, ipcRenderer} = require('electron');
const call = (channel, ...args) => ipcRenderer.invoke('roy:' + channel, ...args);
function listen(channel, callback) {
  const handler = (_event, data) => callback(data);
  ipcRenderer.on('roy:' + channel, handler);
  return () => ipcRenderer.removeListener('roy:' + channel, handler);
}
contextBridge.exposeInMainWorld('roytools', {
  music: (action, payload) => call('music', action, payload),
  onMusic: callback => listen('music', callback),
  proxy: (action, payload) => call('proxy', action, payload),
  onProxy: callback => listen('proxy', callback),
  desktop: (action, payload) => call('desktop', action, payload),
  onCommand: callback => listen('command', callback),
  media: state => call('media', state),
  mediaCover: (id, png) => call('mediaCover', id, png),
  log: (module, message) => call('log', module, message),
  copy: text => call('desktop','copy',text),
  getVersion: () => call('desktop', 'version'),
  setTheme: value => call('desktop','theme',value)
});
