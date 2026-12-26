// Global shader chunk overrides + a helper that patches MeshStandardMaterial-based materials with
// the world's shared environment: aerial perspective (fog sampled from the sky), cloud shadows on the
// sun light and planetary curvature.
import * as THREE from 'three';
import { GLSL_HASH, GLSL_ENV_UNIFORMS, GLSL_ENV_FUNCS } from './glslCommon.js';

const ShaderChunk = THREE.ShaderChunk;
let installed = false;

export function installShaderChunks() {
  if (installed) return;
  installed = true;
  ShaderChunk.project_vertex = /* glsl */ `
vec4 mvPosition = vec4( transformed, 1.0 );
#ifdef USE_BATCHING
  mvPosition = batchingMatrix * mvPosition;
#endif
#ifdef USE_INSTANCING
  mvPosition = instanceMatrix * mvPosition;
#endif
vec4 wPosV = modelMatrix * mvPosition;
#ifdef USE_CURVATURE
  {
    vec2 dcv = wPosV.xz - cameraPosition.xz;
    wPosV.y -= dot(dcv, dcv) * 7.86e-8;
  }
#endif
mvPosition = viewMatrix * wPosV;
gl_Position = projectionMatrix * mvPosition;
`;
  ShaderChunk.fog_pars_vertex = /* glsl */ `
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogWorldPos;
#endif
`;
  ShaderChunk.fog_vertex = /* glsl */ `
#ifdef USE_FOG
  vFogDepth = - mvPosition.z;
  vFogWorldPos = wPosV.xyz;
#endif
`;
  ShaderChunk.fog_pars_fragment = /* glsl */ `
#ifdef USE_FOG
  varying float vFogDepth;
  varying vec3 vFogWorldPos;
#endif
`;
  ShaderChunk.fog_fragment = /* glsl */ `
#if defined( USE_FOG ) && defined( ENV_PATCHED )
  gl_FragColor.rgb = aerialPerspective( gl_FragColor.rgb, vFogWorldPos, cameraPosition );
#endif
`;
}

const LIGHTS_BEGIN_CLOUDS = () => /* glsl */ `
float envCloudShadow = cloudShadowAt( vFogWorldPos );
${ShaderChunk.lights_fragment_begin.replace(
    'getSunLightInfo( sunLight, directLight );',
    'getSunLightInfo( sunLight, directLight );\n\t\tdirectLight.color *= envCloudShadow;'
  )}
`;

// Thin-surface translucency for foliage: light arriving from behind the leaf is transmitted.
const FOLIAGE_DIRECT = /* glsl */ `
	vec3 irradiance = dotNL * directLight.color;
	#ifdef FOLIAGE
	{
		float back = saturate( dot( -geometryNormal, directLight.direction ) );
		float scatter = pow( saturate( dot( geometryViewDir, -directLight.direction ) ), 3.0 );
		vec3 trans = directLight.color * material.diffuseContribution * ( back * 0.55 + scatter * 1.6 ) * uTranslucency;
		reflectedLight.directDiffuse += trans * RECIPROCAL_PI;
	}
	#endif
`;

/**
 * Patch a built-in lit material.
 * opts.key        unique program cache key (required when onCompile differs between materials)
 * opts.foliage    enable leaf translucency (adds `uTranslucency`)
 * opts.onCompile  extra (shader) => void hook for material specific code
 */
export function patchMaterial(material, env, opts = {}) {
  installShaderChunks();
  material.defines = material.defines || {};
  material.defines.USE_CURVATURE = '';
  material.defines.ENV_PATCHED = '';
  if (opts.foliage) material.defines.FOLIAGE = '';
  material.fog = true;
  const extraUniforms = opts.uniforms || {};
  material.onBeforeCompile = (shader, renderer) => {
    Object.assign(shader.uniforms, env, extraUniforms);
    if (opts.foliage && !shader.uniforms.uTranslucency) shader.uniforms.uTranslucency = { value: opts.translucency ?? 0.8 };
    // material specific code first, so the shared environment code lands directly after <common>
    // (i.e. before any material code that depends on it)
    if (opts.onCompile) opts.onCompile(shader, renderer);
    let fs = shader.fragmentShader;
    fs = fs.replace('#include <common>', `#include <common>\n${GLSL_HASH}\n${GLSL_ENV_UNIFORMS}\n${GLSL_ENV_FUNCS}\n${opts.foliage ? 'uniform float uTranslucency;' : ''}`);
    fs = fs.replace('#include <lights_fragment_begin>', LIGHTS_BEGIN_CLOUDS());
    if (opts.foliage) {
      fs = fs.replace('#include <lights_physical_pars_fragment>',
        ShaderChunk.lights_physical_pars_fragment.replace('\tvec3 irradiance = dotNL * directLight.color;', FOLIAGE_DIRECT));
    }
    shader.fragmentShader = fs;
    material.userData.shader = shader;
  };
  const key = opts.key || 'env-default';
  material.customProgramCacheKey = () => key;
  return material;
}

// Depth material for shadow casting objects that animate in the vertex shader (wind) or use alpha test.
export function makeDepthMaterial(opts = {}) {
  const m = new THREE.MeshDepthMaterial({
    depthPacking: THREE.RGBADepthPacking,
    map: opts.map || null,
    alphaTest: opts.alphaTest || 0,
    side: opts.side ?? THREE.FrontSide,
  });
  if (opts.onCompile) {
    m.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, opts.uniforms || {});
      opts.onCompile(shader);
    };
    const key = 'depth-' + (opts.key || 'x');
    m.customProgramCacheKey = () => key;
  }
  return m;
}
