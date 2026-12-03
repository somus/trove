# Choosing a first oscilloscope

Budget: up to Rs 30,000. Need: debugging PWM for the fan controller, looking at I2C and UART lines, checking ripple on power supplies.

## Options considered

| Model | Bandwidth | Channels | Price | Notes |
|---|---|---|---|---|
| Ostrix DS1102 | 100 MHz | 2 | Rs 24,900 | decoding needs a paid licence |
| Ostrix DS1104Z | 100 MHz | 4 | Rs 34,500 | over budget |
| Veltrona VS-70 | 70 MHz | 2 | Rs 21,800 | serial decoding included, small screen |
| Pocket scope PS-20 | 20 MHz | 1 | Rs 6,200 | toy for my use |

## Thinking
Two channels are enough for now. Decoding I2C on screen is what I need most, and the Veltrona includes it for free. 70 MHz is more than enough for signals under 10 MHz. The screen is 7 inch versus 7 inch on the Ostrix, so no real difference.

## Decision
Bought the Veltrona VS-70 on 20 August 2026 for Rs 21,800, with two 10x probes included.

## First use
Found that the fan controller PWM was at 488 Hz instead of 25 kHz because I forgot to change the timer prescaler. The scope paid for itself on day one.
