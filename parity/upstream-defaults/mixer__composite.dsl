search classicNoisedeck
migration 9

from(synth, noise(seed: 1, ridges: true, colorMode: hsv))
  .write(o0)

from(synth, noise(seed: 2, ridges: true, colorMode: hsv))
  .from(mixer, composite(blendTex: read(o0)))
  .write(o1)

render(o1)
