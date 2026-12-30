import * as THREE from 'three';
import { EffectComposer, RenderPass, EffectPass, ToneMappingEffect, ToneMappingMode, BloomEffect, Effect } from 'postprocessing';
import { SkyMaterial, PrecomputedTexturesLoader, AtmosphereParameters } from '@takram/three-atmosphere';
import { CloudsEffect } from '@takram/three-clouds';
import { STBNLoader, Geodetic, Ellipsoid } from '@takram/three-geospatial';
import { weatherScene, WMO } from './weather-scene.js';
import { CelestialSky } from './celestial.js';
import { StarCores } from './star-cores.js';
import { framingSettings, lightComposition } from './composition.js';
import { Lightning } from './lightning.js';
import { HDRLightning } from './hdr-lightning.js';
import { lightningPulse } from './lightning-path.js';
import { Precipitation } from './precipitation.js';
import { createRandom, createCloudField, cloudVelocity } from './motion.js';
import { createFrameLoop, messageChannel, readVisibility } from './lifecycle.js';
import { approach, createCloudGate, createDrawGate, createChangeCheck } from './steady-state.js';
import { createFrameStats } from './frame-stats.js';

const $ = id => document.getElementById(id);
const errors = [];
const originalError = console.error.bind(console);
const recordError = message => { errors.push(message); if(errors.length>100)errors.shift(); };
console.error = (...args) => { recordError(args.map(String).join(' ')); originalError(...args); };
// dispose() removes every window and document listener at once.
const listeners = new AbortController(), listen = { signal: listeners.signal };
window.addEventListener('error', e => recordError(e.message), listen);
window.addEventListener('unhandledrejection', e => recordError(String(e.reason)), listen);
const rad = THREE.MathUtils.degToRad;
const params = new URLSearchParams(location.search);
const embedded = params.has('embedded');
if (embedded) document.body.classList.add('embedded');
const channel = messageChannel(location);
const post = message => { if (embedded) parent.postMessage(message, channel.target); };
let liveModel = null, lastLiveMinute = -1, notifyRendered = false;
let previewIndex = -1;
const previewScenes = Object.keys(WMO).flatMap(code => [true, false].map(isDay => ({weatherCode:Number(code),isDay})));
const softwareCheck = params.get('quality') === 'low';
const pixelRatio = () => softwareCheck ? .5 : Math.min(devicePixelRatio, 1.5);
const seed = params.has('seed') ? Number(params.get('seed')) >>> 0 : crypto.getRandomValues(new Uint32Array(1))[0];
const random = createRandom(seed);
const cloudField = createCloudField(random);
let framing = params.get('view') === 'wide' ? 'wide' : 'flat';
const presets = {
  sunset: { title: 'The last light', index: '01', elevation: -.9, azimuth: -12, coverage: .28, exposure: 10, wind: 12, rain: 0, snow: 0, night: 0, temp: 21, condition: 'Partly cloudy', density: .1, height: 750 },
  sunrise: { title: 'Before the world wakes', index: '02', elevation: 2, azimuth: 18, coverage: .17, exposure: 9, wind: 7, rain: 0, snow: 0, night: 0, temp: 14, condition: 'Mostly clear', density: .065, height: 550 },
  storm: { title: 'A sky coming undone', index: '03', elevation: -10, azimuth: -12, coverage: .48, exposure: 1.6, wind: 44, rain: 1, snow: 0, night: 1, temp: 18, condition: 'Thunderstorms', density: .14, height: 1500 },
  snow: { title: 'The quiet hours', index: '04', elevation: 1, azimuth: 24, coverage: .4, exposure: 6, wind: 10, rain: 0, snow: .28, night: 0, temp: -3, condition: 'Light snow', density: .1, height: 1000 },
};
presets.fog = { title: 'Everything slows down', index: '05', elevation: 5, azimuth: 8, coverage: .22, exposure: 4, wind: 4, rain: 0, snow: 0, night: 0, temp: 8, condition: 'Fog', density: .045, height: 550 };
presets.wind = { title: 'The restless sky', index: '06', elevation: 12, azimuth: -15, coverage: .32, exposure: 8, wind: 65, rain: 0, snow: 0, night: 0, temp: 16, condition: 'Strong wind', density: .08, height: 750 };
presets.blizzard = { title: 'Lost in the snowfall', index: '07', elevation: 3, azimuth: 15, coverage: .98, exposure: 3.8, wind: 38, rain: 0, snow: 1, night: 0, temp: -7, condition: 'Heavy snow', density: .17, height: 650 };
presets.night = { title: 'A thousand quiet lights', index: '08', elevation: -12, azimuth: 14, coverage: .06, exposure: 1.4, wind: 5, rain: 0, snow: 0, night: 1, temp: 9, condition: 'Clear night', density: .055, height: 750 };
presets['cloudy-night'] = { ...presets.night, title: 'Moonlight between clouds', index: '09', coverage: .42, wind: 16, density: .12, condition: 'Cloudy night' };
presets['light-rain'] = { ...presets.sunrise, title:'A passing drizzle', index:'10', condition:'Light rain', rain:.24, coverage:.5, elevation:12 };
presets.rain = { ...presets['light-rain'], title:'Rain on a quiet day', index:'11', condition:'Rain', rain:.55, coverage:.7 };
presets.downpour = { ...presets.rain, title:'The sky opens', index:'12', condition:'Heavy rain', rain:1, coverage:.94, exposure:4 };
presets.storm = { ...presets.storm, night:0, elevation:10, exposure:4, coverage:.9 };
for (const [name, preset] of Object.entries(presets)) {
  preset.fog = name === 'fog' ? .8 : 0;
  preset.lightning = name === 'storm' ? 1 : 0;
  preset.blizzard = name === 'blizzard' ? 1 : 0;
}
let key = 'sunset', current, target, paused = false, cycle = false, frames = 0, elapsed = 0, fps = 0;
let flashAge = 99, nextFlash = 6, sampleStart = 0, sampleFrames = 0;
let renderer, camera, composer, sky, skyPass, clouds, cloudPass, skyMaterial, particles, grade, bloom, celestial, starCores, lightning, lightningPass, cloudAtmosphere, hdrLightning, sizeObserver, stats;
let localFrame, starClock = Date.now();
// Something outside the weather fields changed: view, size, scene or a resume.
let dirty = true, sizeDirty = true;
const viewAim=new THREE.Vector3(), sun=new THREE.Vector3(), moonDirection=new THREE.Vector3(), snowFog=new THREE.Color();
const light = { lightColor: [] }, velocity = {};
const cloudsVisible = createCloudGate(), shouldDraw = createDrawGate();
const sizeChanged = createChangeCheck(), placeChanged = createChangeCheck(), stateChanged = createChangeCheck();
const loop = createFrameLoop({
  // Another workspace does not hide the document, so the shell reports it as `host`.
  conditions: { ready: false, model: !embedded, document: !document.hidden, host: true, page: true, context: true },
  frame,
  request: callback => requestAnimationFrame(callback),
  cancel: id => cancelAnimationFrame(id),
  clock: () => performance.now(),
  onStart() { dirty = true; sampleStart = performance.now(); sampleFrames = 0; },
  // A strike cut off by a pause ends there, also on the separate HDR canvas.
  onStop() { flashAge = 99; hdrLightning?.hide(); stats?.discard(); },
});
function aimCamera() {
  const tilt=rad(framingSettings(framing).tilt);
  viewAim.set(0,Math.cos(tilt),Math.sin(tilt));
  viewAim.transformDirection(localFrame).multiplyScalar(10000).add(camera.position);
  camera.lookAt(viewAim);camera.updateMatrixWorld(true);
}


// A restrained display-space grade, plus a spatial lightning pulse. Weather
// volumes and their illumination are rendered by Takram before this pass.
class WeatherGrade extends Effect {
  constructor() {
    super('WeatherGrade', `
      uniform float nightAmount, flashAmount, fogAmount, snowHaze, viewAspect;
      uniform vec2 fogMotion;
      uniform sampler2D cloudOpacity;
      uniform highp sampler3D fogVolume;
      uniform float nightOvercast;
      uniform vec3 snowFogColor;
      uniform vec2 fogDrift;
      float hash(vec2 p) { return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453); }
      float noise2(vec2 p) {
        vec2 i=floor(p), f=fract(p); f=f*f*(3.-2.*f);
        return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.)),f.x),f.y);
      }
      uniform vec2 flashPosition;
      void mainImage(const in vec4 c, const in vec2 uv, out vec4 outColor) {
        float luminance=dot(c.rgb,vec3(.2126,.7152,.0722));
        vec3 vivid=mix(vec3(luminance),c.rgb,1.16);
        vec3 night = vivid * vec3(.26,.38,.60) + vec3(.004,.007,.013);
        vec3 color = mix(vivid, night, nightAmount);
        if(flashAmount>0.){
          float glow = exp(-length((uv-flashPosition)*vec2(1.,1.2))*5.);
          float structure = .2 + dot(c.rgb,vec3(.25,.5,.25));
          color += flashAmount * glow * structure * vec3(.48,.57,.88);
        }
        // Integrate a moving 3D density field along perspective rays. Height
        // falloff creates a distant mist bank, without a ground/sea silhouette.
        if(fogAmount>.001){
          vec3 ray=normalize(vec3((uv.x-.5)*viewAspect*.72,(uv.y-.46)*.72,1.));
          vec3 drift=vec3(fogMotion.x*18.,0.,fogMotion.y*12.);
          vec3 offset=vec3(fogDrift.x,0.,fogDrift.y);
          float transmittance=1.;
          vec3 scattering=vec3(0.);
          float previous=0.;
          float backlight=exp(-length((uv-vec2(.72,.8))*vec2(viewAspect,1.))*3.);
          float nightBlend=clamp(nightAmount/.42,0.,1.);
          for(int i=0;i<16;i++){
            float t=(float(i)+1.)/16.;
            float distance=4.+t*t*160.;
            float stepLength=distance-previous;
            vec3 p=vec3(0.,5.,0.)+ray*(distance-stepLength*.5);
            vec3 q=(p+drift)*vec3(.0035,.026,.0016)+offset;
            float coarse=texture(fogVolume,q).r;
            float detail=texture(fogVolume,q*2.13+vec3(3.1,7.7,1.9)).r;
            float density=smoothstep(.71,.88,coarse*.78+detail*.22);
            float height=exp(-max(p.y-3.,0.)*.055);
            density=(density*1.25+.025)*height*fogAmount;
            float opacity=1.-exp(-density*stepLength*.032);
            // A nearby sample towards the light gives soft self-shading. Far
            // banks blend toward cooler haze; foreground wisps stay distinct.
            float shade=texture(fogVolume,q+vec3(.04,.075,-.03)).r;
            float illumination=clamp(.72+(coarse-shade)*2.5+backlight*.32,.38,1.2);
            vec3 day=mix(vec3(.16,.22,.28),vec3(.43,.49,.54),t)*illumination;
            day+=vec3(.055,.042,.023)*backlight;
            vec3 night=mix(vec3(.025,.043,.066),vec3(.080,.110,.15),t)*illumination;
            vec3 bank=mix(day,night,nightBlend)+flashAmount*vec3(.18,.22,.30);
            scattering+=transmittance*opacity*bank;
            transmittance*=1.-opacity;
            previous=distance;
            if(transmittance<.025)break;
          }
          color=color*transmittance+scattering;
        }
        // Dramatic scattered sky glow: moving highlights restricted to
        // the renderer's cloud opacity, never painted across clear star gaps.
        if(nightOvercast>.001){
          vec2 q=uv*vec2(viewAspect,1.)*3.2+fogDrift+fogMotion*.35;
          float bank=.68*noise2(q)+.23*noise2(q*2.07+7.)+.09*noise2(q*4.13);
          float highlight=pow(smoothstep(.30,.76,bank),1.4);
          float fill=highlight*texture2D(cloudOpacity,uv).a*nightOvercast;
          color+=vec3(.048,.071,.105)*fill;
        }
        // Fine distant snow uses a much cheaper extinction field.
        float snowVeil=snowHaze;
        if(snowHaze>.001)snowVeil*=.94+.06*noise2(uv*vec2(viewAspect,1.)*4.+fogMotion);
        color=mix(color,snowFogColor,clamp(snowVeil,0.,.98));
        float noise = fract(sin(dot(uv*vec2(1316.,1396.),vec2(12.9898,78.233)))*43758.5453)-.5;
        color += noise/255.;
        outColor = vec4(color,c.a);
      }`, { uniforms: new Map([['fogVolume', new THREE.Uniform(null)], ['cloudOpacity', new THREE.Uniform(null)], ['nightOvercast', new THREE.Uniform(0)], ['viewAspect', new THREE.Uniform(1)], ['fogMotion', new THREE.Uniform(new THREE.Vector2())], ['snowHaze', new THREE.Uniform(0)], ['snowFogColor', new THREE.Uniform(new THREE.Color(.39,.44,.51))], ['fogAmount', new THREE.Uniform(0)], ['fogDrift', new THREE.Uniform(new THREE.Vector2(random()*100, random()*100))], ['nightAmount', new THREE.Uniform(0)], ['flashAmount', new THREE.Uniform(0)], ['flashPosition', new THREE.Uniform(new THREE.Vector2(.7,.65))]]) });
  }
  update() {
    // Clouds swaps temporal targets during its own update earlier in the frame.
    this.uniforms.get('cloudOpacity').value=clouds.atmosphereOverlay?.map ?? null;
  }
}

async function texture2D(url) {
  const texture = await new THREE.TextureLoader().loadAsync(url);
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.colorSpace = THREE.NoColorSpace;
  return texture;
}
async function texture3D(url, size) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Unable to load ${url}`);
  const bytes = new Uint8Array(await response.arrayBuffer());
  if (bytes.length !== size ** 3) throw new Error(`Invalid cloud texture: ${url}`);
  const texture = new THREE.Data3DTexture(bytes, size, size, size);
  texture.format = THREE.RedFormat;
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = texture.wrapR = THREE.RepeatWrapping;
  texture.needsUpdate = true;
  return texture;
}

function setScene(name, immediate = false) {
  if (!presets[name]) return;
  key = name;
  target = { ...presets[name] };
  if (immediate || !current) { current = { ...target }; dirty = true; }
  cycle = false;
  $('cycle').setAttribute('aria-pressed', false);
  $('title').textContent = target.title;
  $('eyebrow').textContent = `STUDY ${target.index}`;
  $('temperature').textContent = target.temp + '°';
  $('condition').textContent = target.condition;
  $('condition-icon').classList.toggle('hidden', !['fog','wind'].includes(name));
  $('condition-icon-use').setAttribute('href', `#icon-${name}`);
  $('sun').value = target.elevation;
  $('clouds').value = target.coverage;
  $('cycle').textContent = name === 'sunrise' || name === 'snow' ? 'Play sunrise' : 'Play sunset';
  if (name === 'night' || name === 'cloudy-night') $('cycle').textContent = 'Move moon';
  document.querySelectorAll('[data-scene]').forEach(button => button.classList.toggle('active', button.dataset.scene === name));
  $('day-night').textContent = target.night > .5 ? 'Night' : 'Day';
  $('day-night').setAttribute('aria-pressed',target.night > .5);
  updateLabels();
  flashAge = 99;
  nextFlash = elapsed + 5 + random()*9;
}
function updateLabels() {
  $('sun-value').textContent = `${Number(target.elevation).toFixed(1)}°`;
  $('cloud-value').textContent = `${Math.round(target.coverage * 100)}%`;
}
function togglePause() { paused = !paused; $('pause').textContent = paused ? 'Resume' : 'Pause'; $('pause').setAttribute('aria-pressed', paused); }
function toggleOverlay() { $('weather').classList.toggle('hidden'); $('overlay').setAttribute('aria-pressed', !$('weather').classList.contains('hidden')); }

function triggerFlash() {
  if (!target?.lightning || !loop.running) return;
  flashAge = 0;
  const point=lightning.trigger();
  grade.uniforms.get('flashPosition').value.set(point.x,1-point.y);
  if (embedded) {
    const pts = lightning.paths?.[0]?.points || [];
    const first = pts[0] || point;
    const last = pts[pts.length - 1] || point;
    const lateral = Math.abs(last.x - first.x) > Math.abs(last.y - first.y);
    post({
      type: 'atmosphere-lightning',
      x: point.x,
      y: point.y,
      x0: first.x,
      x1: last.x,
      lateral,
      branches: lightning.paths ? lightning.paths.length : 1,
      strength: target.lightning || 1,
    });
  }
}

function applyFraming() {
  const flat = framing === 'flat';
  const settings = framingSettings(framing);
  camera.fov = settings.fov;
  aimCamera();
  camera.updateProjectionMatrix();
  camera.updateMatrixWorld(true);
  dirty = true;
  $('framing').textContent = flat ? 'View: layered' : 'View: wide';
  $('framing').setAttribute('aria-pressed', String(flat));
}
function toggleFraming() { framing = framing === 'flat' ? 'wide' : 'flat'; applyFraming(); }
function placeCamera(latitude, longitude) {
  if(!Number.isFinite(latitude) || !Number.isFinite(longitude) || !placeChanged(latitude,longitude))return;
  camera.position.copy(new Geodetic(rad(longitude),rad(latitude),180).toECEF());
  camera.up.copy(Ellipsoid.WGS84.getSurfaceNormal(camera.position));
  localFrame=Ellipsoid.WGS84.getEastNorthUpFrame(camera.position);
  applyFraming();
}
// Runs right before a frame. Resizing a canvas also clears it, so doing it from the
// observer would show an empty sky until the next frame arrives.
function applySize() {
  const ratio=pixelRatio();
  if(!sizeDirty && ratio===renderer.getPixelRatio())return;
  sizeDirty=false;
  const width=Math.max(1,$('scene').clientWidth),height=Math.max(1,$('scene').clientHeight);
  if(!sizeChanged(width,height,ratio))return;
  if(ratio!==renderer.getPixelRatio())renderer.setPixelRatio(ratio);
  camera.aspect=width/height;camera.updateProjectionMatrix();
  composer.setSize(width,height);particles.resize(width,height);lightning.resize(width,height);
  grade.uniforms.get('viewAspect').value=width/height;
  dirty=true;
}

async function init() {
  // Every pass covers the whole screen or blends over it, so no depth is needed.
  renderer = new THREE.WebGLRenderer({ antialias: false, depth: false, powerPreference: 'high-performance' });
  renderer.setPixelRatio(pixelRatio());
  renderer.setSize(innerWidth, innerHeight);
  renderer.toneMapping = THREE.NoToneMapping;
  $('scene').append(renderer.domElement);
  renderer.domElement.addEventListener('webglcontextlost',()=>loop.set('context',false),listen);
  renderer.domElement.addEventListener('webglcontextrestored',()=>{
    // Three restores its GL state first. Queries and extensions belong to the old context.
    stats?.restore();
    loop.set('context',true);
  },listen);
  camera = new THREE.PerspectiveCamera(58, innerWidth/innerHeight, 1, 350000);
  placeCamera(50.08,14.42);
  const scene = new THREE.Scene();
  const [textures, weather, shape, detail, turbulence, stbn, starMap, moonMap, starCoresData] = await Promise.all([
    new PrecomputedTexturesLoader({ format: 'binary', combinedScattering: true, higherOrderScattering: true }).loadAsync('./atmosphere'),
    texture2D('./clouds/local_weather.png'), texture3D('./clouds/shape.bin',128), texture3D('./clouds/shape_detail.bin',32),
    texture2D('./clouds/turbulence.png'), new STBNLoader().loadAsync('./clouds/stbn.bin'),
    new THREE.TextureLoader().loadAsync('./sky/nasa-starmap-8k.jpg'),
    new THREE.TextureLoader().loadAsync('./sky/nasa-moon-2k.jpg'),
    fetch('./sky/nasa-star-cores.bin').then(response=>{if(!response.ok)throw new Error('Unable to load star cores');return response.arrayBuffer();}),
  ]);
  if(loop.disposed)return;
  skyMaterial = new SkyMaterial({ ...textures, ground: false, sun: false, groundAlbedo: new THREE.Color(.015,.017,.02), moon: false, sunAngularRadius: .008 });
  sky = new THREE.Mesh(new THREE.PlaneGeometry(2,2), skyMaterial);
  sky.frustumCulled = false;
  scene.add(sky);
  starMap.colorSpace=THREE.SRGBColorSpace;
  starMap.wrapS=THREE.RepeatWrapping;starMap.wrapT=THREE.ClampToEdgeWrapping;
  // Isotropic mip selection near the celestial pole smears stars radially.
  starMap.minFilter=THREE.LinearFilter;starMap.generateMipmaps=false;
  moonMap.colorSpace=THREE.SRGBColorSpace;
  moonMap.wrapS=THREE.RepeatWrapping;
  celestial = new CelestialSky(scene, seed, starMap, moonMap);
  starCores = new StarCores(scene,starCoresData,celestial.material.uniforms);
  cloudAtmosphere = new AtmosphereParameters();
  clouds = new CloudsEffect(camera,undefined,cloudAtmosphere);
  Object.assign(clouds, textures);
  clouds.localWeatherTexture = weather; clouds.shapeTexture = shape; clouds.shapeDetailTexture = detail;
  clouds.turbulenceTexture = turbulence; clouds.stbnTexture = stbn;
  clouds.qualityPreset = softwareCheck ? 'low' : 'high';
  clouds.temporalUpscale = true;
  // Current upstream light-shaft cascade boundaries are visible near sunrise.
  // Keep cloud self-shadowing; omit that extra pass for this first study.
  clouds.lightShafts = false;
  clouds.shadow.cascadeCount = 1;
  clouds.shadow.mapSize.setScalar(softwareCheck ? 256 : 1024);
  clouds.shadow.maxFar = 120000;
  clouds.clouds.maxIterationCount = softwareCheck ? 80 : 280;
  clouds.clouds.maxShadowLengthIterationCount = softwareCheck ? 24 : 120;
  clouds.shapeOffset.fromArray(cloudField.shape);
  clouds.shapeDetailOffset.fromArray(cloudField.detail);
  clouds.shapeRepeat.setScalar(.00055);
  clouds.localWeatherOffset.fromArray(cloudField.weather);
  // There is no geometry for an aerial-perspective effect to shade, only sky behind
  // the clouds. Their own composite is the same blend without that large shader.
  clouds.skipRendering = false;
  composer = new EffectComposer(renderer,{ frameBufferType:THREE.HalfFloatType, multisampling:0, depthBuffer:false });
  skyPass = new RenderPass(scene,camera);
  composer.addPass(skyPass);
  // For the same reason every cloud ray ends at the far plane. One constant texel
  // replaces a full-resolution depth target and its copy in every frame.
  const farDepth = new THREE.DataTexture(new Uint8Array([255]),1,1,THREE.RedFormat);
  farDepth.needsUpdate = true;
  cloudPass = new EffectPass(camera,clouds);
  cloudPass.setDepthTexture(farDepth);
  composer.addPass(cloudPass);
  lightning = new Lightning(createRandom(seed ^ 0x85ebca6b));
  lightningPass = new RenderPass(lightning.scene,lightning.camera);
  lightningPass.clearPass.enabled=false;
  composer.addPass(lightningPass);
  bloom = new BloomEffect({ intensity:.35, luminanceThreshold:1.5, luminanceSmoothing:.5, mipmapBlur:true });
  grade = new WeatherGrade();
  grade.uniforms.get('fogVolume').value=shape;
  // Preserve bloom → tone mapping → grade ordering in one shader, avoiding a
  // full-resolution half-float framebuffer write/read between the last two.
  composer.addPass(new EffectPass(camera,bloom,new ToneMappingEffect({ mode:ToneMappingMode.AGX }),grade));
  particles = new Precipitation(renderer, createRandom(seed ^ 0x9e3779b9));
  setScene(presets[params.get('scene')] ? params.get('scene') : 'sunset',true);
  sizeObserver = new ResizeObserver(()=>{sizeDirty=true;});
  sizeObserver.observe($('scene'));
  applySize();
  window.lab = { ready:true, setScene, flash:triggerFlash, freezeFlash:false, dispose,
    settleFrame: () => new Promise(resolve => requestAnimationFrame(() => {
      renderer.getContext().finish();
      requestAnimationFrame(resolve);
    })),
    diagnostics:()=>({ frames, fps:Math.round(fps), errors, scroll:document.documentElement.scrollHeight>innerHeight || document.documentElement.scrollWidth>innerWidth,
      width:innerWidth,height:innerHeight,scene:key,seed,framing,horizonClearance:framingSettings(framing).tilt-camera.fov/2,light:lightComposition(current.elevation,current.azimuth,current.night,current.blizzard,current.snow),snow:current.snow,blizzard:current.blizzard,night:current.night,rain:current.rain,lightning:target.lightning,weatherCode:target.weatherCode,coverage:target.coverage,wind:target.wind,canvas:[renderer.domElement.width,renderer.domElement.height],cssSize:[renderer.domElement.clientWidth,renderer.domElement.clientHeight],celestialViewport:celestial.material.uniforms.viewport.value.toArray(),cloudOffset:clouds.localWeatherOffset.toArray(),shapeOffset:clouds.shapeOffset.toArray(),renderer:renderer.getContext().getParameter(renderer.getContext().getExtension('WEBGL_debug_renderer_info')?.UNMASKED_RENDERER_WEBGL || renderer.getContext().RENDERER),
      hdr:hdrLightning ? hdrLightning.diagnostics() : {enabled:false,reason:'No storm yet'},
      moon:moonState(),
      textures:renderer.info.memory.textures,programs:renderer.info.programs.length,paused,elapsed }) };
  if(params.has('perf')) {
    stats = createFrameStats(renderer.getContext(),()=>performance.now());
    renderer.info.autoReset = false;
    window.lab.perf = () => ({ running:loop.running, conditions:loop.conditions, pauses:loop.pauses, ...stats.read(),
      drawCalls:renderer.info.render.calls, skyPass:skyPass.enabled, cloudPass:cloudPass.enabled,
      canvas:[renderer.domElement.width,renderer.domElement.height], pixelRatio:renderer.getPixelRatio(),
      geometries:renderer.info.memory.geometries, textures:renderer.info.memory.textures, programs:renderer.info.programs.length });
  }
  $('loading').classList.add('hidden');
  post({type:'atmosphere-ready'});
  loop.set('ready',true);
}

// Everything that follows from the eased weather, the view and, at night, the time.
function applyWeather() {
  lightComposition(current.elevation,current.azimuth,current.night,current.blizzard,current.snow,light);
  const elev=rad(current.elevation), az=rad(current.azimuth);
  sun.set(Math.sin(az)*Math.cos(elev),Math.cos(az)*Math.cos(elev),Math.sin(elev)).transformDirection(localFrame);
  skyMaterial.sunDirection.copy(sun);
  celestial.update(elapsed,current,light,camera,starClock);
  starCores.update(current.night);
  const lunar=celestial.lunar;
  const moonlight=lunar.fraction*lunar.fraction;
  // Soft ambient fill keeps moonless overcast readable. Direct moonlight still
  // follows the composed Moon; the fill does not expose stars through clouds.
  moonDirection.set(light.x*2-1,light.y*2-1,.5).unproject(camera).sub(camera.position).normalize();
  if(moonlight>.01)moonDirection.copy(celestial.material.uniforms.moonDirection.value);
  clouds.sunDirection.copy(sun).lerp(moonDirection,current.night).normalize();
  const cloudLight=THREE.MathUtils.lerp(1,.035+.025*moonlight,current.night);
  const skyLight=THREE.MathUtils.lerp(1,.25,current.night);
  cloudAtmosphere.sunRadianceToRelativeLuminance.copy(AtmosphereParameters.DEFAULT.sunRadianceToRelativeLuminance).multiplyScalar(cloudLight);
  cloudAtmosphere.skyRadianceToRelativeLuminance.copy(AtmosphereParameters.DEFAULT.skyRadianceToRelativeLuminance).multiplyScalar(skyLight);
  clouds.skyLightScale=THREE.MathUtils.lerp(1,.6,current.night);
  clouds.coverage=current.coverage;
  clouds.cloudLayers[0].densityScale=current.density;
  clouds.cloudLayers[1].densityScale=current.density*.7;
  clouds.cloudLayers[1].height=current.height;
  // At full night the celestial plane is opaque and replaces every sky pixel.
  // Keep the atmospheric sky throughout dawn/dusk blending.
  sky.visible=current.night!==1;
  snowFog.setRGB(.39+light.warmth*.045*(1-current.blizzard)-current.blizzard*.19,.44-current.blizzard*.20,.51-light.warmth*.045*(1-current.blizzard)-current.blizzard*.205);
  grade.uniforms.get('snowHaze').value=light.haze;
  grade.uniforms.get('snowFogColor').value.copy(snowFog);
  renderer.toneMappingExposure=current.exposure;
  grade.uniforms.get('fogAmount').value=current.fog;
  grade.uniforms.get('nightOvercast').value=current.night*THREE.MathUtils.smoothstep(current.coverage,.68,.93);
}

function frame(now,dt) {
  const started=stats && performance.now();
  if(stats)renderer.info.reset();
  if(embedded && previewIndex<0 && Math.floor(Date.now()/60000)!==lastLiveMinute) applyLiveModel(liveModel,false);
  applySize();
  let changed=dirty;dirty=false;
  if (!paused) {
    elapsed+=dt;starClock=Date.now();
    if(cycle) {
      const direction=['sunrise','snow','night','cloudy-night'].includes(key)?1:-1;
      target.elevation+=direction*dt*.18;
      if(target.elevation>12 || target.elevation< -12) { cycle=false; $('cycle').setAttribute('aria-pressed',false); }
      $('sun').value=target.elevation;updateLabels();
    }
    if(approach(current,target,dt))changed=true;
    if(target.lightning>.5&&elapsed>nextFlash) { triggerFlash();nextFlash=elapsed+7+random()*11; }
    if(!window.lab.freezeFlash) flashAge+=dt;
  }
  const night=current.night!==0, frameDt=paused?0:dt, flash=lightningPulse(flashAge);
  // Stars turn and the Moon moves, but settled daylight depends on nothing else.
  if(changed||night)applyWeather();
  lightning.update(flash);lightningPass.enabled=flash>.002;
  if(target.lightning&&!hdrLightning)hdrLightning=new HDRLightning($('scene'));
  cloudVelocity(elapsed,current.wind,cloudField.phase,velocity);
  clouds.localWeatherVelocity.set(velocity.x*.000025,velocity.y*.000025);
  clouds.shapeVelocity.set(velocity.x*.00015,velocity.y*.00015,.000025*current.wind);
  clouds.shapeDetailVelocity.set(velocity.x*.00019,velocity.y*.00019,.000037*current.wind);
  grade.uniforms.get('nightAmount').value=current.night*.42*(1-Math.min(flash,1)*.9);
  grade.uniforms.get('flashAmount').value=flash;
  grade.uniforms.get('fogMotion').value.x+=frameDt*(.012+current.wind*.0012);
  grade.uniforms.get('fogMotion').value.y+=frameDt*.006;
  const cloudy=cloudPass.enabled=cloudsVisible(current.coverage);
  if(!cloudy) {
    // CloudsEffect moves its field while rendering. Keep an empty one drifting too.
    clouds.localWeatherOffset.addScaledVector(clouds.localWeatherVelocity,frameDt);
    clouds.shapeOffset.addScaledVector(clouds.shapeVelocity,frameDt);
    clouds.shapeDetailOffset.addScaledVector(clouds.shapeDetailVelocity,frameDt);
  }
  // A clear, dry, settled day is a still image: the canvas already shows it.
  const draw=shouldDraw(changed||notifyRendered||cloudy||night||flash>0||current.fog>0||current.rain>0||current.snow>0);
  if(draw) {
    stats?.begin(started);
    // The composer leaves the sky in its first buffer and the cloud pass writes the
    // second, so clouds can move across a settled day without redrawing the sky.
    skyPass.enabled=changed||night||!cloudy;
    composer.render(frameDt);
  }
  particles.render(elapsed,current.rain,current.snow,current.wind,flash,light,snowFog,current.blizzard);
  hdrLightning?.render(lightning,flash,renderer.domElement.width,renderer.domElement.height);
  frames++;sampleFrames++;
  if (notifyRendered) { post({type:'atmosphere-rendered'}); notifyRendered=false; }
  if(now-sampleStart>1000){fps=sampleFrames*1000/(now-sampleStart);if(!embedded)$('fps').textContent=`${Math.round(fps)} FPS · WEBGL2`;sampleStart=now;sampleFrames=0;}
  stats?.end(draw);
}

// By day no frame needs the Moon, so diagnostics brings it up to date themselves.
function moonState() {
  const {lunar}=celestial;
  lunar.update(starClock,camera.position);
  return {fraction:lunar.fraction,altitude:lunar.altitude,angularRadius:lunar.angularRadius};
}
function dispose() {
  if(loop.disposed)return;
  loop.dispose();
  listeners.abort();
  sizeObserver?.disconnect();
  hdrLightning?.dispose();
  composer?.dispose();
  // Losing the context returns all GPU memory now, not at some later collection.
  renderer?.dispose();renderer?.forceContextLoss();
}

document.querySelectorAll('[data-scene]').forEach(button=>button.addEventListener('click',()=>setScene(button.dataset.scene),listen));
$('sun').addEventListener('input',e=>{target.elevation=+e.target.value;cycle=false;$('cycle').setAttribute('aria-pressed',false);updateLabels();},listen);
$('clouds').addEventListener('input',e=>{target.coverage=+e.target.value;updateLabels();},listen);
function toggleDayNight() {
  if(!target)return;
  cycle=false;$('cycle').setAttribute('aria-pressed',false);
  target.night=target.night>.5?0:1;
  target.elevation=target.night?-12:12; target.exposure=target.night?1.4:(presets[key]?.night===0?presets[key].exposure:7);
  $('day-night').textContent=target.night?'Night':'Day';
  $('day-night').setAttribute('aria-pressed',Boolean(target.night));
  $('sun').value=target.elevation;updateLabels();
}
// Always answers the shell. The minute tick (requested = false) speaks up only when
// something other than the sun's height changed.
function notifyWeatherState(requested = true) {
  const state = {
    rain: target.rain,
    snow: target.snow,
    wind: target.wind,
    night: target.night,
    fog: target.fog || 0,
    lightning: target.lightning || 0,
    blizzard: target.blizzard || 0,
    hail: target.hail || 0,
    weatherCode: target.weatherCode,
    preview: previewIndex >= 0,
  };
  if (stateChanged(...Object.values(state)) || requested) post({ type: 'atmosphere-state', state });
}
function applyLiveModel(model, requested = true) {
  if(!model || !renderer || !current)return;
  const next=weatherScene(model.current,model.location);
  if(!next)return;
  const first=!liveModel;
  const moved=liveModel && (liveModel.location?.latitude!==model.location?.latitude || liveModel.location?.longitude!==model.location?.longitude);
  liveModel=model;lastLiveMinute=Math.floor(Date.now()/60000);
  if(moved)previewIndex=-1;
  if(previewIndex>=0)return;
  key='live';target=next;cycle=false;
  if(requested)notifyRendered=true;
  placeCamera(model.location?.latitude,model.location?.longitude);
  if(first){current={...target};dirty=true;loop.set('model',true);}
  if(!next.lightning)flashAge=99;
  notifyWeatherState(requested);
}
function previewWindSpeed(info) {
  if (!info) return 8;
  if (info.family === 'storm') return 38;
  if (info.family === 'snow' && info.intensity >= 0.6) return 34;
  if (info.family === 'rain' && info.intensity >= 0.8) return 26;
  if (info.family === 'rain' || info.family === 'drizzle') return 16;
  return 8;
}
function stepPreview(step) {
  if(!liveModel || !Number.isInteger(step) || Math.abs(step)!==1)return;
  const count=previewScenes.length+1;
  previewIndex=((previewIndex+1+step+count)%count)-1;
  if(previewIndex<0){applyLiveModel(liveModel);return;}
  const sceneInfo = previewScenes[previewIndex];
  const windSpeed = previewWindSpeed(WMO[sceneInfo.weatherCode]);
  key='preview';cycle=false;
  target=weatherScene({...sceneInfo,windSpeed},liveModel.location);
  target.elevation=sceneInfo.isDay?18:-12;
  if(!target.lightning) flashAge=99;
  else nextFlash = elapsed + 1.4;
  notifyWeatherState();
}
window.addEventListener('message',event=>{
  if(!embedded || event.source!==parent || !channel.accepts(event.origin))return;
  const visible=readVisibility(event.data);
  if(visible!==null)loop.set('host',visible);
  else if(event.data?.type==='weather-model')applyLiveModel(event.data.model);
  else if(event.data?.type==='atmosphere-step')stepPreview(event.data.step);
  else if(event.data?.type==='atmosphere-live'){previewIndex=-1;applyLiveModel(liveModel);}
  else if(event.data?.type==='atmosphere-flash')triggerFlash();
},listen);
document.addEventListener('visibilitychange',()=>loop.set('document',!document.hidden),listen);
window.addEventListener('pagehide',event=>{ if(event.persisted)loop.set('page',false); else dispose(); },listen);
window.addEventListener('pageshow',()=>loop.set('page',true),listen);
$('day-night').addEventListener('click',toggleDayNight,listen);
$('framing').addEventListener('click',toggleFraming,listen);
$('pause').addEventListener('click',togglePause,listen);
$('overlay').addEventListener('click',toggleOverlay,listen);
$('cycle').addEventListener('click',()=>{cycle=!cycle;$('cycle').setAttribute('aria-pressed',cycle);},listen);
$('close').addEventListener('click',()=>window.close(),listen);
window.addEventListener('keydown',e=>{
  if(embedded || e.target instanceof HTMLInputElement) return;
  if(['1','2','3','4','5','6','7','8','9'].includes(e.key))setScene(Object.keys(presets)[+e.key-1]);
  if(e.key.toLowerCase()==='h')document.body.classList.toggle('clean');
  if(e.key.toLowerCase()==='u')toggleOverlay();
  if(e.code==='Space'){e.preventDefault();togglePause();}
  if(e.key.toLowerCase()==='v')toggleFraming();
  if(e.key.toLowerCase()==='n')toggleDayNight();
  if(e.key.toLowerCase()==='l')triggerFlash();
},listen);
init().catch(error=>{
  if(loop.disposed)return;
  dispose();
  post({type:'atmosphere-error'});
  window.labError=String(error.stack||error);
  console.error(error);
  $('loading').querySelector('p').textContent='The sky could not load';
  $('loading').querySelector('small').textContent=error.message;
});
