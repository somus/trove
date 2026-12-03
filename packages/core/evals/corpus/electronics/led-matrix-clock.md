# LED matrix wall clock

A clock for the NGO hall so that classes start and end on time. Four 8x8 MAX7219 modules in a row, a DS3231 real time clock, and an Arduino Nano.

## Features
- Shows time in large digits, scrolls the date every minute
- Brightness changes with an LDR: dim at night, bright in the day
- A buzzer beeps twice at 5:30 pm and 7:00 pm, the start and end of the weekday class
- A coin cell keeps time during power cuts, and the DS3231 drifts less than a minute per year

## Wiring
MAX7219 DIN to D11, CLK to D13, CS to D10. DS3231 on A4 (SDA) and A5 (SCL). LDR divider on A0 with a 10k resistor. Buzzer on D6 through an NPN transistor.

## Case
Printed in black PLA on the Kreon in three parts with a smoked acrylic front. Total print time 9 hours.

## PCB
The first version was on perfboard and had a loose wire that made the display flicker. Version 2 is a small custom board; see the PCB order notes.

## Cost
About Rs 1,450 including the acrylic sheet.

## Known issues
At full brightness the 4 modules draw nearly 1 A. Limited the brightness to level 8 out of 15 so a phone charger can power it.
