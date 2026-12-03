# Fan controller board for the purifier

Goal: make the purifier quiet at night and automatic in the day, with a coloured status light for Dadi.

## Parts
- ATtiny1616 microcontroller
- 120 mm 12 V PWM fan (4 wire)
- PMS5003 particle sensor on the UART pins
- One WS2812 LED for the green / yellow / red status
- Rotary encoder for manual speed
- AP63203 buck converter, 12 V to 3.3 V

## PWM
The fan wants 25 kHz PWM. The first build ran at 488 Hz and the fan made a whining sound at low speed. Changed the timer to TCA0 with a period that gives 25 kHz. Whine gone. Tach output read through an interrupt to show RPM on the serial port.

## Speed curve
| PM2.5 (ug/m3) | Fan duty |
|---|---|
| below 30 | 25 percent |
| 30 to 60 | 45 percent |
| 60 to 120 | 70 percent |
| above 120 | 100 percent |
Night mode from 11 pm to 6 am caps duty at 45 percent and turns the LED off.

## Board
Two layer, 50 x 40 mm, designed in KiCad. Kept the fan power traces 1 mm wide. Put a 470 uF capacitor at the fan connector because the fan start current made the sensor reset.

## Results
Night noise went from 52 dB to 36 dB at 1 metre. The enclosure for the board was printed in PETG.

## Todo
- Filter life counter: count fan hours weighted by duty and blink the LED blue after 900 weighted hours
