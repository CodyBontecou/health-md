// Fixed platform adapter: no ambient timers, logging, SDK, filesystem or network module.
Object.defineProperty(globalThis, 'nativeLoggingHook', {
  value: function () { throw new Error('host_capability_unavailable'); },
  writable: false, configurable: false, enumerable: false,
});
(function () {
  'use strict';
  var bridge = globalThis.nativeModuleProxy.HealthMdDailyShadow;
  var activeToken = null;
  var alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
  function failure() { throw new Error('host_unavailable'); }
  function boundedText(value, limit) {
    if (typeof value !== 'string' || value.length > limit) return false;
    var count = 0;
    for (var i = 0; i < value.length; i++) {
      var unit = value.charCodeAt(i);
      if (unit >= 0xd800 && unit <= 0xdbff) {
        var next = value.charCodeAt(++i);
        if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
        count += 4;
      } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
      else count += unit < 128 ? 1 : unit < 2048 ? 2 : 3;
      if (count > limit) return false;
    }
    return true;
  }
  function encode(bytes) {
    if (!(bytes instanceof Uint8Array) || bytes.length > 65536) return failure();
    var result = '';
    for (var i = 0; i < bytes.length; i += 3) {
      var a = bytes[i], b = bytes[i + 1], c = bytes[i + 2];
      result += alphabet[a >>> 2] + alphabet[(a & 3) << 4 | (b || 0) >>> 4]
        + (i + 1 < bytes.length ? alphabet[(b & 15) << 2 | (c || 0) >>> 6] : '=')
        + (i + 2 < bytes.length ? alphabet[c & 63] : '=');
    }
    return result;
  }
  function decode(value) {
    if (typeof value !== 'string' || value.length > 87384 || value.length % 4 !== 0
        || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) return failure();
    var size = value.length / 4 * 3 - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0);
    if (size > 65536) return failure();
    var bytes = new Uint8Array(size), position = 0;
    for (var i = 0; i < value.length; i += 4) {
      var a = alphabet.indexOf(value[i]), b = alphabet.indexOf(value[i + 1]);
      var c = alphabet.indexOf(value[i + 2]), d = alphabet.indexOf(value[i + 3]);
      bytes[position++] = a << 2 | b >>> 4;
      if (position < size) bytes[position++] = b << 4 | c >>> 2;
      if (position < size) bytes[position++] = c << 6 | d;
    }
    if (encode(bytes) !== value) return failure();
    return bytes;
  }
  async function invoke(operation, args, bytes, kind) {
    if (activeToken === null) return failure();
    var token = activeToken, json = JSON.stringify(args);
    if (!boundedText(json, 1024)) return failure();
    var response = await bridge.invoke(token, operation, json, bytes === undefined ? '' : encode(bytes));
    if (activeToken !== token || !boundedText(response, 98304)) return failure();
    var value = JSON.parse(response);
    if (kind === 'bytes') return decode(value);
    if (kind === 'string') { if (typeof value !== 'string') return failure(); return value; }
    if (value !== null) return failure();
  }
  var ports = Object.freeze({
    sha256: Object.freeze({
      create: function () { return invoke('sha_create', {}, undefined, 'string'); },
      update: function (handle, bytes) { return invoke('sha_update', {handle: handle}, bytes); },
      finish: function (handle) { return invoke('sha_finish', {handle: handle}, undefined, 'string'); },
      discard: function (handle) { return invoke('sha_discard', {handle: handle}); },
    }),
    spool: Object.freeze({
      begin: function (purpose, maximumByteCountDecimal) {
        return invoke('spool_begin', {purpose: purpose, maximumByteCountDecimal: maximumByteCountDecimal}, undefined, 'string');
      },
      append: function (handle, offsetDecimal, bytes) { return invoke('spool_append', {handle: handle, offsetDecimal: offsetDecimal}, bytes); },
      seal: function (handle, descriptor) { return invoke('spool_seal', {handle: handle, byteCountDecimal: descriptor.byteCountDecimal, sha256: descriptor.sha256}); },
      read: function (handle, offsetDecimal, maximumBytes) { return invoke('spool_read', {handle: handle, offsetDecimal: offsetDecimal, maximumBytes: maximumBytes}, undefined, 'bytes'); },
      drop: function (handle) { return invoke('spool_drop', {handle: handle}); },
    }),
    yieldToHost: function () { return invoke('tick', {}); },
  });
  var control = globalThis.HealthMdDailyShadowHost.createControl(ports);
  globalThis.RN$registerCallableModule('DailyShadowCallable', function () {
    return {
      execute: function (token, controlJSON, chunkBase64) {
        if (activeToken !== null || !boundedText(token, 36)) { bridge.complete(token, null); return; }
        activeToken = token;
        Promise.resolve().then(function () { return control.execute(controlJSON, chunkBase64); })
          .then(function (response) {
            if (activeToken !== token) return;
            bridge.complete(token, boundedText(response, 98304) ? response : null);
            activeToken = null;
          }, function () {
            if (activeToken !== token) return;
            bridge.complete(token, null); activeToken = null;
          });
      },
      cancel: function (token) {
        if (activeToken !== null && activeToken === token) {
          try { control.cancel(); } catch (_) { bridge.complete(activeToken, null); activeToken = null; }
        }
      },
    };
  });
})();
