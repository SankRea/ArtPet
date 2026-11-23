/* global PIXI */
const bridge = window.arkpet;
const hit = document.querySelector('#pet-hit');
const bubble = document.querySelector('#bubble');
const loading = document.querySelector('#loading');
const modelUrl = filename => renderModel.assetBase + encodeURIComponent(filename);
let app, pet, world, envelope, renderModel, fit = 1, direction = 1, bubbleTimer;
let prefs = { paused: false, visible: true, wander: true }, pose = 'default', dragging = false, pointerPressed = false;
let animationFrame = null, nextAnimationFrame = 0, playbackFrameRate = 60;
let resolutionQuery;
let actionMap = {}, actionVariants = {}, animationBottoms = new Map(), idleBounds, currentAnimation, displayReady = false, animated = false, hitElapsed = 0, lastHitSignature = '', lastPetRect = '';
const voicePlayer = new window.ArkPetVoice(data => bridge.voiceCaption(data), (modelId, message) => bridge.voiceError(modelId, message));

function say(text, duration = 3200, reminder = false) {
  clearTimeout(bubbleTimer);
  bubble.classList.toggle('reminder', reminder);
  bubble.textContent = text; bubble.hidden = false;
  bubble.style.top = Math.max(66, bubble.offsetHeight + 8, (Number.parseFloat(hit.style.top) || 0) - 12) + 'px';
  bubbleTimer = setTimeout(() => { bubble.hidden = true; }, duration);
}

function play(action, animation) {
  if (!pet) return;
  const name = actionVariants[action]?.includes(animation) ? animation : actionMap[action] || actionMap.default;
  if (!name) return;
  pet.state.clearTracks();
  pet.skeleton.setToSetupPose();
  pet.state.setAnimation(0, name, true);
  pet.update(0);
  pose = action; currentAnimation = name;
  animated = pet.spineData.animations.find(animation => animation.name === name)?.duration > 0;
  if (displayReady) { app.render(); updateHitArea(); updatePlayback(); }
}

function applyAction({ action, manual = true, voice = true, animation }) {
  if (!pet) return;
  if (!actionMap[action]) { say('当前模型不支持此动作。'); return; }
  play(action, animation); layout();
  const clipId = { interact: '034', special: '036', relax: '010', sit: '010', sleep: '010' }[action];
  if (voice && clipId) voicePlayer.play(clipId, manual);
}

// Sample the model's own poses once so the pool, hair and props have room.
// The resulting fixed envelope prevents the character from bouncing as bounds change.
function measureEnvelope() {
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  const bottoms = new Map();
  const enabledNames = new Set(Object.values(actionVariants).flat());
  for (const animation of pet.spineData.animations.filter(item => enabledNames.has(item.name))) {
    let bottom = -Infinity;
    pet.state.clearTracks(); pet.skeleton.setToSetupPose();
    pet.state.setAnimation(0, animation.name, false);
    for (let frame = 0; frame <= 16; frame++) {
      pet.update(frame === 0 ? 0 : animation.duration / 16);
      const rect = pet.getLocalBounds();
      if (rect.width <= 0 || rect.height <= 0) continue;
      minX = Math.min(minX, rect.x); minY = Math.min(minY, rect.y);
      maxX = Math.max(maxX, rect.x + rect.width); maxY = Math.max(maxY, rect.y + rect.height);
      bottom = Math.max(bottom, rect.y + rect.height);
    }
    if (Number.isFinite(bottom)) bottoms.set(animation.name, bottom);
  }
  if (![minX, minY, maxX, maxY].every(Number.isFinite) || maxX <= minX || maxY <= minY) throw new Error('模型没有可显示的骨骼区域。');
  animationBottoms = bottoms;
  return { minX, minY, maxX, maxY, width: maxX - minX, height: maxY - minY };
}

function resizeCanvas() {
  const { renderer } = app;
  const resolution = window.devicePixelRatio;
  // Pixi rounds the backing dimensions to whole device pixels.
  if (renderer.resolution === resolution &&
      renderer.width === Math.round(innerWidth * resolution) &&
      renderer.height === Math.round(innerHeight * resolution)) return false;
  if (renderer.resolution !== resolution) renderer.resolution = resolution;
  renderer.resize(innerWidth, innerHeight);
  return true;
}

function watchCanvasResolution() {
  // Rebuild the query around the new density so it can detect the next change.
  resolutionQuery?.removeEventListener('change', watchCanvasResolution);
  resolutionQuery = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
  resolutionQuery.addEventListener('change', watchCanvasResolution);
  if (resizeCanvas() && displayReady) app.render();
}

function layout() {
  if (!app || !envelope) return;
  resizeCanvas();
  fit = Math.min((innerWidth - 24) / envelope.width, (innerHeight - 94) / envelope.height);
  world.scale.set(fit * direction, fit);
  world.position.set(innerWidth / 2 - (envelope.minX + envelope.maxX) / 2 * fit * direction, innerHeight - 10 - envelope.maxY * fit);
  const visualX1 = world.x + envelope.minX * fit * direction, visualX2 = world.x + envelope.maxX * fit * direction;
  const animationBottom = animationBottoms.get(currentAnimation) ?? idleBounds.bottom;
  bridge.geometry({ width: innerWidth, height: innerHeight, footX: world.x + idleBounds.centerX * fit * direction,
    footY: world.y + animationBottom * fit, halfWidth: Math.max(8, idleBounds.width * fit * 0.24),
    visualLeft: Math.max(0, Math.floor(Math.min(visualX1, visualX2) - 4)),
    visualRight: Math.min(innerWidth, Math.ceil(Math.max(visualX1, visualX2) + 4)) });
  updateHitArea();
  if (displayReady) app.render();
}

function configureForm(id) {
  if (!pet) return;
  const form = renderModel.forms.find(item => item.id === id) || renderModel.forms[0];
  prefs.form = form.id;
  const animations = pet.spineData.animations;
  const names = animations.map(animation => animation.name);
  actionMap = {}; actionVariants = {};
  for (const [action, candidates] of Object.entries(form.animations)) {
    const matches = candidates.flatMap(candidate => names.filter(name => name.toLowerCase() === candidate.toLowerCase()).concat(names.filter(name => name.toLowerCase().startsWith(`${candidate.toLowerCase()}_`))));
    const name = matches.find(name => animations.find(animation => animation.name === name).duration > 0) || matches[0];
    if (name) { actionMap[action] = name; actionVariants[action] = [...new Set(matches)]; }
  }
  if (!actionMap.default) throw new Error('当前形态缺少待机动画。');
  play('default');
  const bounds = pet.getLocalBounds();
  idleBounds = { centerX: bounds.x + bounds.width / 2, bottom: bounds.y + bounds.height, width: bounds.width };
  envelope = measureEnvelope();
  play('default'); layout();
  bridge.ready({ modelId: renderModel.id, form: form.id, actions: actionMap, variants: actionVariants, animations: pet.spineData.animations.map(animation => ({ name: animation.name, duration: animation.duration })) });
}

function clickAction() { bridge.interact(); }

function updateHitArea() {
  if (!prefs.visible) return;
  const rectangles = [];
  if (pet && !hit.hidden) {
    const rect = pet.getBounds();
    const left = Math.max(0, Math.floor(rect.x - 3)), top = Math.max(0, Math.floor(rect.y - 3));
    const right = Math.min(innerWidth, Math.ceil(rect.x + rect.width + 3)), bottom = Math.min(innerHeight, Math.ceil(rect.y + rect.height + 3));
    const petRect = `${left},${top},${right},${bottom}`;
    if (petRect !== lastPetRect) {
      lastPetRect = petRect;
      Object.assign(hit.style, { left: `${left}px`, top: `${top}px`, width: `${Math.max(0, right - left)}px`, height: `${Math.max(0, bottom - top)}px` });
      bubble.style.left = `${innerWidth / 2}px`;
      bubble.style.top = Math.max(66, bubble.offsetHeight + 8, top - 12) + 'px';
    }
    rectangles.push({ x: left, y: top, width: right - left, height: bottom - top });
  }
  if (!loading.hidden) {
    const r = loading.getBoundingClientRect();
    rectangles.push({ x: r.x, y: r.y, width: r.width, height: r.height });
  }
  const signature = JSON.stringify(rectangles);
  if (signature !== lastHitSignature) { lastHitSignature = signature; bridge.hitRects(rectangles); }
}

hit.addEventListener('pointerdown', event => {
  if (event.button !== 0 || prefs.clickThrough) return;
  event.preventDefault();
  pointerPressed = true;
  hit.setPointerCapture(event.pointerId);
  bridge.startDrag();
});
hit.addEventListener('pointerup', event => {
  if (event.button !== 0) return;
  pointerPressed = false;
  bridge.endDrag(false);
  if (hit.hasPointerCapture(event.pointerId)) hit.releasePointerCapture(event.pointerId);
});
hit.addEventListener('pointercancel', () => { pointerPressed = false; bridge.endDrag(true); });
hit.addEventListener('lostpointercapture', () => { if (pointerPressed) { pointerPressed = false; bridge.endDrag(true); } });
hit.addEventListener('dblclick', () => bridge.command('settings'));
hit.addEventListener('keydown', event => {
  if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); clickAction(); }
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') { event.preventDefault(); bridge.walk(event.key === 'ArrowLeft' ? -1 : 1); }
  if (event.key === 'ContextMenu' || (event.shiftKey && event.key === 'F10')) { event.preventDefault(); bridge.contextMenu(); }
});
hit.addEventListener('wheel', event => {
  event.preventDefault();
  // Pinch gestures can arrive as Ctrl+wheel; they must not resize the pet.
  if (event.ctrlKey || event.metaKey || event.deltaY === 0) return;
  const percent = Math.round((prefs.scale ?? 0.75) * 100) + (event.deltaY < 0 ? 5 : -5);
  bridge.settings({ scale: Math.max(50, Math.min(150, percent)) / 100 });
}, { passive: false });
document.addEventListener('contextmenu', event => { event.preventDefault(); bridge.contextMenu(); });
document.querySelector('#retry').addEventListener('click', () => location.reload());
document.querySelector('#open-settings').addEventListener('click', () => bridge.command('settings'));
document.querySelector('#quit').addEventListener('click', () => bridge.command('quit'));

bridge.onDragging(() => {
  dragging = true; hit.classList.add('dragging');
  clearTimeout(bubbleTimer); bubble.hidden = true;
  voicePlayer.stop(); updatePlayback();
});
bridge.onDragEnd(({ moved, cancelled }) => {
  pointerPressed = false; dragging = false; hit.classList.remove('dragging');
  updatePlayback();
  if (!moved && !cancelled) clickAction();
});
bridge.onAction(applyAction);
bridge.onVoice(clipId => voicePlayer.play(clipId));
bridge.onVoiceStop(() => { voicePlayer.stop(true); clearTimeout(bubbleTimer); bubble.hidden = true; });
bridge.onReminder(({ text, clipId }) => {
  if (!prefs.visible || prefs.fullscreenSuspended) return;
  if (clipId && voicePlayer.allowed()) voicePlayer.play(clipId);
  else if (text) say(text, 12000, true);
});
bridge.onForm(id => { try { configureForm(id); } catch (error) { showError(error); } });
bridge.onMotion(({ walking, direction: nextDirection }) => {
  if (!pet) return;
  if (walking) {
    direction = nextDirection; play('move'); layout();
  } else if (pose === 'move') { play('default'); layout(); }
});
function applyState(value) {
  prefs = value;
  hit.classList.toggle('show-focus-outline', value.showFocusOutline === true);
  voicePlayer.configure(value);
  if (!value.visible || value.paused || value.fullscreenSuspended) { clearTimeout(bubbleTimer); bubble.hidden = true; }
  updatePlayback();
  updateHitArea();
}
function animate(time) {
  animationFrame = null;
  const interval = 1000 / playbackFrameRate;
  if (time + 0.5 >= nextAnimationFrame) {
    // Keep fractional milliseconds: Pixi 7's maxFPS truncates them and skips frames.
    nextAnimationFrame += Math.max(1, Math.floor((time - nextAnimationFrame + 0.5) / interval) + 1) * interval;
    app.ticker.update(time);
  }
  animationFrame = requestAnimationFrame(animate);
}
function updatePlayback() {
  if (!app) return;
  const configuredFrameRate = [30, 60, 120].includes(prefs.frameRate) ? prefs.frameRate : 60;
  const frameRate = pose === 'sleep' ? Math.min(configuredFrameRate, 60) : configuredFrameRate;
  if (playbackFrameRate !== frameRate) {
    playbackFrameRate = frameRate;
    nextAnimationFrame = app.ticker.lastTime + 1000 / frameRate;
  }
  const playing = displayReady && animated && prefs.model?.id === renderModel.id && prefs.visible && !document.hidden && !prefs.paused && !prefs.fullscreenSuspended && !prefs.error && !dragging;
  if (playing && animationFrame === null) {
    app.ticker.lastTime = performance.now();
    nextAnimationFrame = app.ticker.lastTime + 1000 / frameRate;
    animationFrame = requestAnimationFrame(animate);
  } else if (!playing && animationFrame !== null) {
    cancelAnimationFrame(animationFrame); animationFrame = null;
  }
}
bridge.onState(applyState);
window.addEventListener('resize', layout);
document.addEventListener('visibilitychange', () => { updatePlayback(); if (document.hidden) voicePlayer.stop(true); });

async function init() {
  try {
    applyState(await bridge.getState());
    renderModel = prefs.model;
    document.title = `${prefs.model.name} · 桌面宠物`;
    hit.setAttribute('aria-label', `${prefs.model.name}：点击互动，拖动或抛掷，右键菜单`);
    if (!window.PIXI?.spine) throw new Error('渲染依赖缺失，请通过 start.cmd 重新启动并安装依赖。');
    // HTMLImageElement + PMA preserves the upstream premultiplied texture.
    await PIXI.Assets.init({ preferences: { preferCreateImageBitmap: false, preferWorkers: false } });
    app = new PIXI.Application({ width: innerWidth, height: innerHeight, backgroundAlpha: 0, antialias: false, autoDensity: true, resolution: window.devicePixelRatio, powerPreference: 'low-power', autoStart: false });
    watchCanvasResolution();
    // All interaction uses the HTML hit area; disable Pixi's duplicate pointer listeners and system ticker.
    app.renderer.events?.setTargetElement(null);
    app.stage.eventMode = 'none';
    document.querySelector('#scene').appendChild(app.view);
    const atlasResponse = await fetch(modelUrl(renderModel.atlas));
    if (!atlasResponse.ok) throw new Error('本地图集文件缺失。');
    const atlasText = await atlasResponse.text();
    const atlas = await new Promise((resolve, reject) => {
      new PIXI.spine.TextureAtlas(atlasText, (pageName, callback) => {
        if (/[\\/]/.test(pageName) || pageName.includes('..')) { reject(new Error('纹理页路径无效。')); callback(null); return; }
        PIXI.Assets.load({ src: modelUrl(pageName), data: { alphaMode: PIXI.ALPHA_MODES.PMA } })
          .then(texture => { try { callback(texture.baseTexture); } catch (error) { reject(error); } })
          .catch(error => { reject(error); callback(null); });
      }, loaded => loaded ? resolve(loaded) : reject(new Error('无法读取图集。')));
    });
    const skeletonResponse = await fetch(modelUrl(renderModel.skeleton));
    if (!skeletonResponse.ok) throw new Error('本地骨骼文件缺失。');
    const skeletonBytes = await skeletonResponse.arrayBuffer();
    const prefix = new TextDecoder().decode(skeletonBytes.slice(0, 64)).replace(/^\uFEFF/, '').trimStart();
    const skeletonUrl = modelUrl(prefix.startsWith('{') ? 'skeleton.json' : renderModel.skeleton);
    const resource = await PIXI.Assets.load({ src: skeletonUrl, data: { spineAtlas: atlas } });
    pet = new PIXI.spine.Spine(resource.spineData);
    pet.autoUpdate = false;
    pet.localDelayLimit = 0;
    pet.stateData.defaultMix = 0;
    world = new PIXI.Container(); world.addChild(pet); app.stage.addChild(world);
    configureForm(prefs.form);
    if (prefs.model.id !== renderModel.id) return;
    loading.hidden = true; hit.hidden = false; updateHitArea();
    app.ticker.add(() => {
      pet.update(Math.min(app.ticker.deltaMS / 1000, 0.1));
      hitElapsed += app.ticker.deltaMS;
      const hitInterval = pose === 'move' ? 150 : pose === 'sleep' ? 500 : 250;
      if (hitElapsed >= hitInterval) { hitElapsed = 0; updateHitArea(); }
    });
    displayReady = true; app.render();
    applyState(prefs);
  } catch (error) {
    showError(error);
  }
  updateHitArea();
}

function showError(error) {
  displayReady = false;
  voicePlayer.stop(true);
  console.error(error); updatePlayback(); hit.hidden = true; loading.hidden = false;
  document.querySelector('#loading-dot').hidden = true;
  document.querySelector('#load-title').textContent = '模型加载失败';
  document.querySelector('#load-detail').textContent = error.message || String(error);
  document.querySelector('#error-actions').hidden = false;
  bridge.error(error.message || String(error));
}

window.addEventListener('beforeunload', () => {
  resolutionQuery?.removeEventListener('change', watchCanvasResolution);
  cancelAnimationFrame(animationFrame); voicePlayer.stop(true); clearTimeout(bubbleTimer); app?.destroy(true, { children: true });
});
init();
