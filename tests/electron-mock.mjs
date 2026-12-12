// Minimal mock of electron.ipcMain for tests.
export const ipcMain = {
  _handlers: new Map(),
  _listeners: new Map(),
  handle(channel, listener) {
    this._handlers.set(channel, listener);
  },
  on(channel, listener) {
    this._listeners.set(channel, listener);
  },
  _reset() {
    this._handlers.clear();
    this._listeners.clear();
  },
  async _invoke(channel, payload) {
    const handler = this._handlers.get(channel);
    if (!handler) throw new Error(`No handler for ${channel}`);
    return await handler({}, payload);
  },
  async _emit(channel, payload) {
    const listener = this._listeners.get(channel);
    if (!listener) throw new Error(`No listener for ${channel}`);
    return await listener({}, payload);
  },
};
