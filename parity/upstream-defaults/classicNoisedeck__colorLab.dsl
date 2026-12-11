search classicNoisedeck
migration 9

from(synth, noise(seed: 1, ridges: true, colorMode: hsv))
  .colorLab()
  .write(o0)

render(o0)
