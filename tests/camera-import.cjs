const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../desktop/main.js'), 'utf8');

function harness(t, initial = 'missing') {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'studio-camera-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const handlers = new Map(), events = [], calls = [];
  let mode = initial;
  let now = Date.now();
  class Clock extends Date { static now() { return now; } }
  const photo = Buffer.from('synthetic camera bytes, no client photos');
  fs.writeFileSync(path.join(root, 'settings.json'), JSON.stringify({ homeFolder: path.join(root, 'library') }));
  const electron = {
    app: { getVersion: () => 'test', getPath: () => root, whenReady: () => ({ then() {} }), on() {} },
    ipcMain: { handle: (name, fn) => handlers.set(name, fn) },
  };
  function execFile(command, args, options, done) {
    calls.push([command, ...args]);
    if (args.includes('--delete-file')) throw new Error('Tests must never delete camera originals');
    if (mode === 'missing') return done(Object.assign(new Error('missing'), { code: 'ENOENT' }), '', '');
    if (mode === 'broken') return done(Object.assign(new Error('broken'), { code: 'EACCES' }), '', 'private error');
    if (args.includes('--version')) return done(null, 'gphoto2 synthetic', '');
    if (args.includes('--auto-detect')) {
      if (mode === 'scan-error') return done(new Error('timeout'), '', 'private camera identity');
      return done(null, 'Model                          Port\n----------------------------------------------------------\n' + (mode === 'empty' ? '' : 'Synthetic Camera               usb:001,002\n'), '');
    }
    if (args.includes('--list-files')) {
      if (mode === 'busy') return done(new Error('busy'), '', 'private file name');
      return done(null, '#1 TEST.JPG  rd  123 KB image/jpeg\n', '');
    }
    if (args.includes('--get-file')) {
      fs.writeFileSync(args[args.indexOf('--filename') + 1], photo);
      return done(null, '', '');
    }
    throw new Error('Unexpected camera command');
  }
  const context = vm.createContext({
    require: name => name === 'electron' ? electron : name === 'electron-updater' ? { autoUpdater: { on() {} } } : name === 'child_process' ? { execFile } : require(name),
    process: { platform: 'linux', env: {}, getuid: () => 1000 }, console, Buffer, Date: Clock, setTimeout, clearTimeout, setInterval, clearInterval,
  });
  vm.runInContext(source + `\nlistMountedVolumes = async () => [];
    mainWindow = { isDestroyed: () => false, webContents: { send: (channel, payload) => testEvents.push({channel, payload}) } };
    globalThis.cameraTest = { pollCameras, scanCameraDevices };`, Object.assign(context, { testEvents: events }));
  return { handlers, events, calls, root, photo, api: context.cameraTest, setMode: value => mode = value, expireCache: () => now += 16000 };
}

test('manual scan distinguishes missing helper from an empty camera list', async t => {
  const h = harness(t);
  const result = await h.handlers.get('library:scan-cameras')();
  assert.equal(result.devices.length, 0);
  assert.match(result.diagnostic, /Install gphoto2/);
  assert.equal(h.handlers.get('library:get-info')().cameraDiagnostic, result.diagnostic);
  h.setMode('empty');
  const empty = await h.handlers.get('library:scan-cameras')();
  assert.equal(empty.devices.length, 0);
  assert.equal(empty.diagnostic, '');
});

test('automatic polling publishes one actionable warning and preserves it across cached polls', async t => {
  const h = harness(t);
  await h.api.pollCameras();
  await h.api.pollCameras();
  assert.equal(h.calls.length, 1);
  assert.equal(h.events.length, 1);
  assert.equal(h.events[0].channel, 'library:camera-scan-status');
  assert.match(h.events[0].payload.diagnostic, /Install gphoto2/);
});

for (const [mode, pattern] of [['broken', /could not start/], ['scan-error', /could not scan/], ['busy', /could not read its photos/]]) {
  test(`manual and automatic scans report ${mode} without leaking command output`, async t => {
    const h = harness(t, mode);
    const result = await h.handlers.get('library:scan-cameras')();
    assert.equal(result.devices.length, 0);
    assert.match(result.diagnostic, pattern);
    assert.doesNotMatch(result.diagnostic, /private/);
    await h.api.pollCameras();
    assert.match(h.events[0].payload.diagnostic, pattern);
  });
}

for (const automatic of [false, true]) {
  test(`${automatic ? 'automatic detection' : 'manual scan'} supports copy-only import after helper recovery`, async t => {
    const h = harness(t);
    await h.api.pollCameras();
    h.setMode('healthy');
    let camera;
    if (automatic) {
      h.expireCache();
      await h.api.pollCameras();
      camera = h.events.find(e => e.channel === 'library:camera-detected').payload;
    } else {
      camera = (await h.handlers.get('library:scan-cameras')()).devices[0];
    }
    assert.equal(camera.photoCount, 1);
    assert.equal(h.handlers.get('library:get-info')().cameraDiagnostic, '');
    const result = await h.handlers.get('library:import-camera')(null, { deviceId: camera.id, deleteOriginals: false });
    assert.equal(result.copied, 1);
    assert.equal(result.deleted, 0);
    assert.equal(result.failed, 0);
    assert.deepEqual(fs.readFileSync(result.records[0].sourcePath), h.photo);
    assert.equal(h.calls.some(call => call.includes('--delete-file')), false);
  });
}

test('RPM camera dependencies retain the installed builder defaults', () => {
  const config = require('../package.json').build;
  const { default: FpmTarget } = require('app-builder-lib/out/targets/FpmTarget');
  for (const item of [...FpmTarget.prototype.getDefaultDepends('rpm'), 'gphoto2', 'gvfs-gphoto2', 'gvfs-fuse']) {
    assert.ok(config.rpm.depends.includes(item), `Missing ${item}`);
  }
  assert.equal(config.linux.depends, undefined, 'RPM names must not affect Debian builds');
});

const rendererSource = fs.readFileSync(path.join(__dirname, '../app.js'), 'utf8');
function rendererFunction(name, nextName) {
  const start = rendererSource.indexOf(`function ${name}(`);
  return rendererSource.slice(rendererSource.lastIndexOf('async ', start) === start - 6 ? start - 6 : start,
    rendererSource.indexOf(`function ${nextName}(`, start)).replace(/async\s*$/, '');
}

test('manual scan renders the actionable diagnostic and clears it after recovery', async () => {
  let response = { devices: [], diagnostic: 'Install gphoto2 using your software manager.' };
  const state = { libraryInfo: { enabled: true } };
  const context = vm.createContext({ state, window: { itszLibrary: { scanCameras: async () => response } }, renderLibraryState() {}, console, formatCameraPhotoCount: () => '1 photo' });
  vm.runInContext(rendererFunction('scanForCameras', 'setDeleteCameraOriginals') + '\nglobalThis.scan = scanForCameras;', context);
  await context.scan();
  assert.equal(state.libraryInfo.cameraStatus, 'Camera needs attention');
  assert.equal(state.libraryInfo.cameraDiagnostic, response.diagnostic);
  response = { devices: [{ id: 'synthetic' }], diagnostic: '' };
  await context.scan();
  assert.equal(state.libraryInfo.cameraStatus, 'Detected');
  assert.equal(state.libraryInfo.cameraDiagnostic, '');
});

test('automatic scan diagnostic reaches the renderer without a manual scan', async () => {
  let statusListener, detectedListener;
  const state = { libraryInfo: {} };
  const library = {
    onCameraScanStatus: fn => statusListener = fn,
    onCameraDetected: fn => detectedListener = fn,
    getInfo: async () => ({ cameraDiagnostic: 'Install gphoto2 using your software manager.' }),
  };
  const context = vm.createContext({ state, window: { itszLibrary: library }, renderLibraryState() {}, console });
  vm.runInContext(rendererFunction('initDesktopLibrary', 'chooseHomeFolder') + '\nglobalThis.init = initDesktopLibrary;', context);
  await context.init();
  assert.equal(state.libraryInfo.cameraStatus, 'Camera needs attention');
  statusListener({ diagnostic: '' });
  detectedListener({ id: 'synthetic' });
  assert.equal(state.libraryInfo.cameraDiagnostic, '');
  assert.equal(state.libraryInfo.cameraStatus, 'Detected');
});
