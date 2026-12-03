# Voltix BPS-3005 Linear Bench Power Supply: User Manual (my cleaned up copy)

The printed manual that came in the box was a poor translation with tiny print. This is my own rewritten version, with notes from my use of the unit, so that I (and the volunteers in the girls' tinkering club) can actually follow it. Model: Voltix BPS-3005, single channel, 0 to 30 V, 0 to 5 A. Bought in January 2026 for Rs 6,850.

## 1. Safety first

1. The unit runs on 230 V AC mains. Opening the case exposes mains voltage on the transformer primary and on the switch. Unplug the mains cord and wait at least five minutes before removing any screw of the case.
2. Never block the ventilation slots on the sides and back. The linear regulator wastes a lot of power as heat when the output voltage is low and the current is high.
3. Use the unit on a dry, flat surface. Keep liquids, including soldering flux bottles and drinks, away from it.
4. Always use the three pin mains cord supplied. The metal case is connected to earth through the third pin. Do not use a two pin adapter.
5. Do not connect the output to a battery without a series diode or without understanding what happens when the supply is switched off; a charged battery can push current back into the output stage.
6. The output is safe to touch at low voltage, but at 30 V and 5 A you can still get burns from shorted wires heating up. Use proper leads with insulated crocodile clips or banana plugs.
7. Children must use the unit only under the supervision of an adult volunteer, and with the current limit set to a low value before connecting anything.

## 2. What is in the box

- The power supply unit
- Mains cord with a three pin plug
- One pair of test leads: red and black banana plugs to crocodile clips
- The original printed manual
- A warranty card (12 months from the date of purchase)

Check that the unit does not rattle when you tilt it. A loose screw or nut inside can short something.

## 3. Front panel

From left to right:

- **Power switch**: a rocker switch at the bottom left.
- **Voltage display**: a four digit red LED display showing the output voltage, with a resolution of 0.01 V below 10 V and 0.1 V above.
- **Current display**: a four digit green LED display showing the output current, with a resolution of 0.001 A.
- **CV indicator**: a green LED that is on when the unit is in constant voltage mode.
- **CC indicator**: a red LED that is on when the unit is in constant current mode, that is, when the current limit is active.
- **Voltage knobs**: COARSE and FINE. The coarse knob covers the full range in about ten turns; the fine knob adds or subtracts about 1 V.
- **Current knobs**: COARSE and FINE, working in the same way for the current limit.
- **Output terminals**: red (positive), black (negative) and green (earth, connected to the case).

## 4. Back panel

- Mains input socket (IEC C14)
- Mains voltage selector, set at the factory to 230 V. Do not change it.
- Cooling fan outlet

## 5. First use

1. Place the unit on the bench with at least 10 cm of free space on each side and at the back.
2. Turn both current knobs fully anticlockwise (minimum).
3. Turn both voltage knobs fully anticlockwise.
4. Connect the mains cord and turn on the power switch. Both displays should light up, showing close to 0.00 V and 0.000 A. The CV light should be on.
5. Slowly turn the voltage coarse knob clockwise and watch the voltage rise. Turn it up to about 5 V, then back to 0.
6. Turn off the unit.

If the displays do not light up, check the mains socket with another appliance, and check that the mains cord is pushed fully into the back of the unit.

## 6. Understanding constant voltage and constant current

A bench supply has two limits working at the same time: a voltage limit and a current limit. Whichever limit is reached first decides how the unit behaves.

**Constant voltage (CV) mode.** If the load draws less current than the current limit, the unit holds the output voltage at the value you set. The current is whatever the load wants. This is the normal mode for powering circuits.

**Constant current (CC) mode.** If the load tries to draw more current than the current limit, the unit reduces the output voltage just enough to keep the current at the limit. The CC light comes on. This protects your circuit and the supply. It is also useful for driving LEDs and for charging some types of batteries correctly.

A simple way to remember: the supply gives you the voltage you asked for, unless that would mean more current than you allowed. Then it gives you the current you allowed, at whatever voltage that needs.

## 7. Setting the current limit before connecting a circuit

This is the most important habit to learn. It saves components and sometimes saves your fingers.

1. With the output leads not connected to anything, set the voltage you need, for example 5.00 V.
2. Turn the current knobs fully anticlockwise.
3. Short the red and black crocodile clips together. Since the current limit is at minimum, nothing bad happens: the CC light comes on and the current display shows a very small value.
4. While the leads are shorted, turn the current coarse knob slowly clockwise until the current display shows the limit you want, for example 0.200 A for a small Arduino circuit.
5. Remove the short. The display goes back to the voltage you set, and the CV light comes on.
6. Now connect your circuit. If it draws more than 0.2 A, for example because of a wiring mistake or a reversed component, the supply limits the current and the CC light tells you something is wrong.

In the tinkering club we use these starting limits:

| Circuit | Voltage | Current limit |
|---|---|---|
| LED with resistor | 5 V | 30 mA |
| Arduino or ESP32 board on its 5 V pin | 5 V | 300 mA |
| Small DC motor | 6 V | 500 mA |
| 12 V fan | 12 V | 300 mA |
| Unknown circuit, first power up | as needed | 100 mA |

## 8. Using the supply for common jobs

### 8.1 Powering a microcontroller project
Set 5 V or 3.3 V depending on the board, with the current limit around 300 mA. Connect the red lead to the board's power pin and the black lead to ground. Watch the current display for the first few seconds. An ESP32 typically draws around 50 to 80 mA when idle and peaks of over 200 mA when WiFi starts.

### 8.2 Testing an LED without a resistor
Set the voltage to about 3 V for a red LED, with a current limit of 10 to 20 mA. The supply will go into CC mode and drive the LED at the limit. This is a quick way to check LED colour and polarity. Do not do this with the voltage set high and the current limit high; the LED will die instantly.

### 8.3 Checking a motor
Set the voltage to the motor's rated value and the current limit a little above its expected running current. When the motor starts, the current will briefly rise and the CC light may flash. If the CC light stays on, the motor may be jammed or shorted.

### 8.4 Finding a short circuit on a board
Set a low voltage, around 1 V, and a current limit of about 1 A. Connect to the power rails of the shorted board. The supply goes into CC mode and pushes current through the short. Carefully touch components with a finger or use a thermal camera; the shorted part will become warm first. This works well for finding a failed ceramic capacitor. Never leave the board unattended while doing this.

### 8.5 Charging a battery
The supply can charge a lead acid battery or a single lithium cell if you set both the voltage and current correctly, but it does not stop charging on its own. Only do this while watching it, and only if you understand the charging profile for that chemistry. For lithium cells, a dedicated charger module is much safer and is what we use in the club.

### 8.6 Measuring ripple
I measured the output ripple with my oscilloscope at 12 V and 2 A load: about 4 mV peak to peak. This is very low and is the main reason to choose a linear supply over a switching one for audio and sensor work.

### 8.7 Using the supply in the tinkering club
In the girls' club sessions we follow a fixed routine so that every session starts the same way. One volunteer is in charge of the supply for the whole session and is the only person who changes the knobs. Before the girls arrive, the volunteer sets the voltage and the current limit for the day's project and writes both values on a sticky note on top of the unit. Every circuit is checked by a second person before it is connected. When a circuit does not work, the first thing we look at is the CC light, not the circuit. This has saved a surprising number of components, especially reversed electrolytic capacitors and LEDs connected without resistors.

We also teach the girls to read the two displays together. If the current suddenly rises while the voltage stays the same, something in the circuit has changed: a motor has stalled, a wire has slipped, or a component has failed. Learning to notice this is more valuable than any single project.

### 8.8 Things the supply cannot do
It cannot produce a negative voltage on its own, so circuits that need both positive and negative rails (for example some op amp circuits) need a second supply or a separate converter. It cannot be controlled from a computer, so it is not suitable for automatic test sequences. It also does not have a memory for preset values; every session starts from the knob positions you left.

## 9. Heat and duty cycle

A linear supply drops the difference between its internal voltage and the output voltage across the pass transistors, and that power becomes heat. The worst case is low output voltage with high current, for example 3 V at 5 A.

The fan turns on automatically when the heatsink gets warm. In my unit it starts at around 1.5 A of output current at low voltages. The fan is somewhat noisy but not unbearable.

If the internal temperature goes too high, the unit reduces its output. If you notice the output voltage dropping under a steady load, check the ventilation and give the unit a break.

## 10. Accuracy and calibration

The displays are accurate to about plus or minus 0.5 percent plus two digits, according to the original manual. Compared with my multimeter, the voltage display reads about 0.03 V high at 12 V. The current display reads within 2 mA up to 1 A.

There are two small trimmer potentiometers on the display board for calibration. I have not touched them, and I would not recommend it unless you have a reference meter you trust.

## 11. Care and cleaning

- Wipe the front panel with a dry or slightly damp cloth. No sprays.
- Blow the dust out of the ventilation slots every few months with a hand blower. Do not use a vacuum cleaner nozzle directly on the slots.
- Clean the output terminals if the leads feel loose or the voltage under load drops more than expected; oxidised terminals add resistance.
- Store the leads coiled loosely, not wound tightly around the unit.

## 12. Specifications

| Parameter | Value |
|---|---|
| Output voltage | 0 to 30 V, continuously adjustable |
| Output current | 0 to 5 A, continuously adjustable |
| Load regulation (CV) | 0.01 percent plus 3 mV |
| Line regulation (CV) | 0.01 percent plus 3 mV |
| Ripple and noise (CV) | less than 1 mV rms |
| Display | 4 digit LED, voltage and current |
| Protection | current limit, over temperature |
| Mains input | 230 V AC, 50 Hz |
| Dimensions | 290 x 160 x 130 mm |
| Weight | 5.2 kg (because of the transformer) |
| Operating temperature | 0 to 40 C |

## 13. Troubleshooting

**The displays do not light up.**
Check the mains socket and cord first. If the mains is fine and the unit is still completely dead, see section 14 below.

**The output voltage cannot be raised above a few volts.**
The current limit is probably at minimum and the load is drawing current. Look at the CC light. Raise the current limit or disconnect the load.

**The CC light is on with nothing connected.**
The leads might be touching each other, or there is a short in the leads. Disconnect the leads from the terminals and check again.

**The output voltage drifts by a few tens of millivolts over the first ten minutes.**
This is normal while the unit warms up. For precise work, switch the unit on ten minutes before you need it.

**The fan runs all the time even with no load.**
The temperature sensor may be loose or the fan control transistor may have failed. This needs a technician.

**The voltage display flickers.**
Usually a loose connector between the main board and the display board. Requires opening the unit; see the safety section first.

## 14. Replacing the mains fuse

The unit is protected by a glass cartridge fuse in a small drawer that is part of the mains input socket on the back panel. If the unit is completely dead and the mains socket and cord are fine, the fuse has probably blown, usually because of a mains surge or a fault inside.

1. Turn off the power switch and unplug the mains cord from the back of the unit.
2. Use a small flat screwdriver to pull out the drawer just below the IEC socket.
3. The drawer holds two fuses: the one in use, nearest the socket, and a spare in the outer slot.
4. Replace the blown fuse only with the same type and rating: **T3.15A 250V, 5 x 20 mm, slow blow (time delay)**. Do not use a fast acting fuse; the large transformer draws a high inrush current at switch on and a fast fuse will blow every time. Do not use a higher rating; it will not protect the transformer in case of a fault.
5. Push the drawer back in, connect the mains cord, and switch on.
6. If the new fuse blows immediately, do not try another. There is a fault inside the unit, and it must be checked by a technician.

My unit blew its fuse once, in July 2026, during a power cut when the inverter switched over. I bought a pack of ten T3.15A slow blow fuses from Gada Electronics for Rs 120 and kept five in the drawer of the club tool box.

## 15. Warranty and service

The warranty is 12 months from the date of purchase and covers manufacturing defects. It does not cover damage from opening the case, mains surges, or misuse. Service is through the seller. Keep the invoice and the warranty card together.
