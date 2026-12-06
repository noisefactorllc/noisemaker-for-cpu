search synth, points, render
migration 1
camera(pos: [0, 0, 2], target: [0, 0, 0], up: [0, 1, 0], fov: 60, height: 2)

perlin(seed: 0, scale: 35, colorMode: rgb)
  .write(o1)

perlin(seed: 0, scale: 22, octaves: 4, colorMode: mono)
  .write(o2)

solid()
  .pointsEmit(seed: 0, stateSize: x64)
  .heightGrid(heightTex: read(o2), diffuseTex: read(o1), heightScale: 25)
  .pointsBillboardRender(seed: 42, viewMode: perspective, rotation: vec3(31.512679, 0, 0), translation: vec3(0, -0.3, 0.55), zoom: 0.8, focalDistance: 2, sizeDistance: 0, brightnessDistance: 0, pointSize: 2, density: 100, intensity: 0, inputIntensity: 0, depositOpacity: 65)
  .write(o0)

render(o0)
