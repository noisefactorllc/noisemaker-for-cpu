search classicNoisedeck
migration 9

from(synth, noise(seed: 1, ridges: true, colorMode: hsv))
  .write(o0)

shapes3d(tex: read(o0))
  .write(o1)

render(o1)
