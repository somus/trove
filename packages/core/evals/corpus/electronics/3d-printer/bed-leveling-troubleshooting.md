# Kreon K3: first layer and bed levelling problems

Printer: Kreon K3 (220 x 220 bed, Bowden extruder), PEI spring steel sheet
Date: February 2026

## Symptom
First layer not sticking on the front left corner. Lines look round and loose there, while the back right corner is squashed so thin that the nozzle scrapes the sheet. Prints of the NGO name badges kept curling up at the corners.

## Things I tried
1. Paper method at all four corners with the hot end at 200 C and the bed at 60 C. Better, but after two prints the front left drifted again.
2. Checked the bed springs. The yellow springs were soft and one had lost tension. Replaced all four with the silicone spacers (Rs 260 for a set of four). This made the biggest difference.
3. Cleaned the PEI sheet with isopropyl alcohol. Fingerprints from handling were also part of the problem.
4. Mesh check with a printed 5 x 5 test pattern. The bed has a dip of roughly 0.15 mm in the middle. Not bad enough for a glass plate yet.
5. Z offset: final value -1.42 mm, saved to the firmware with M500.

## Settings that work now
- First layer height 0.24 mm, width 120 percent
- First layer speed 20 mm/s
- Bed 65 C for PLA
- Brim of 4 mm for anything with sharp corners

## Next
Consider adding a BLTouch style probe. Price around Rs 2,900. The mainboard has a spare header, but needs a firmware rebuild.
