# Balcony plant watering with ESP32

Started: April 2026. Goal: keep the six balcony pots alive when we travel for a week.

## Hardware
- ESP32 DevKit V1
- 3 capacitive soil moisture sensors (the resistive ones corrode in a month, avoid)
- 2 mini submersible pumps in a 10 litre bucket
- 2 relay modules (later replaced by a logic level MOSFET board, the relays clicked loudly at night)
- 12 V 2 A adapter with a buck converter down to 5 V for the ESP32

## Calibration
Raw ADC values from the sensor: about 3,050 in dry air and about 1,320 in a glass of water. Mapped to 0 to 100 percent. The tulsi pot reads 38 percent one day after watering, so the trigger is set at 30 percent.

## Logic
- Read every 10 minutes, average of 20 samples
- If moisture is below 30 percent and it is between 6 am and 9 am, run the pump for 8 seconds
- Never run a pump more than twice a day, as a safety limit in case a sensor falls out of the pot
- Deep sleep between readings to save power

## Software
Arduino framework, PlatformIO. Readings are sent over MQTT to the Raspberry Pi at home and shown on a small Grafana page.

## Results
During the Kerala trip in May all six plants survived. The bucket needed 4.5 litres for seven days.

## Todo
Add a float switch so the pump does not run dry when the bucket is empty.
