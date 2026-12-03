const test = require('node:test');
const assert = require('node:assert/strict');
const {EventEmitter} = require('node:events');
const {Readable} = require('node:stream');
const {musicNetwork} = require('../src/music-network.cjs');

function responseFromChromium(responseHeaders) {
  const session = {setProxy: async()=>{}, closeAllConnections: async()=>{}};
  const fetch = musicNetwork(session, ()=>null, {request:()=>{
    const request = new EventEmitter();
    request.end = () => {
      const response = Readable.from([Buffer.from('测试')]);
      response.statusCode=200;
      response.headers=responseHeaders;
      request.emit('response',response);
    };
    return request;
  }});
  return fetch('https://example.invalid/music');
}

test('Chromium已解压的歌词支持字符串和数组响应头，长度取实际读取的字节数', async () => {
  for (const encoding of ['gzip', ['br'], 'identity, gzip']) {
    const response = await responseFromChromium({'content-type':'text/plain','content-length':'42',
      'content-encoding':encoding,'accept-ranges':'bytes','content-range':'bytes 0-41/100',
      'etag':'"file-1"','content-disposition':['attachment; filename="AC／DC 歌词.lrc"']});
    assert.equal(await response.text(),'测试');
    assert.equal(response.headers.get('content-length'),null);
    assert.equal(response.headers.get('content-range'),null);
    assert.equal(response.headers.get('accept-ranges'),null);
    assert.equal(response.headers.get('content-type'),'text/plain');
    assert.equal(response.headers.get('etag'),'"file-1"');
  }
});

test('原始字节响应保留长度和分段信息', async () => {
  const response = await responseFromChromium({'content-type':['audio/mpeg'],'content-encoding':'identity',
    'content-length':'6','content-range':['bytes 0-5/100'],'accept-ranges':'bytes'});
  assert.equal(await response.text(),'测试');
  assert.equal(response.headers.get('content-length'),'6');
  assert.equal(response.headers.get('content-range'),'bytes 0-5/100');
  assert.equal(response.headers.get('accept-ranges'),'bytes');
});
