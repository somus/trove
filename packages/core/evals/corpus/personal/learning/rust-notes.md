# Learning Rust: notes

Started in July 2026 with the official book, about 30 minutes a day on weekdays.

## Ownership, in my own words
- Every value has one owner. When the owner goes out of scope, the value is dropped.
- Assigning a String to another variable moves it; the old variable cannot be used.
- Borrowing with & gives read access, with &mut gives write access, but only one &mut at a time and no & while a &mut exists.

## Things that confused me
- String vs &str. String owns heap data; &str is a view. Functions should usually take &str.
- Why I could not keep a reference into a Vec and then push to it. Pushing may move the whole buffer, so the reference could dangle. The compiler is right.
- Lifetimes in struct definitions. Avoided them for now by storing owned data.

## Small projects
1. A CLI that reads my electricity bill text files and prints units per month. Done.
2. A port of the expense tracker script. Halfway.
3. Firmware for the purifier controller in Rust on an RP2040? Maybe later; the ATtiny version works.

## Useful commands
cargo new, cargo run, cargo clippy, cargo fmt, cargo test

## Opinion so far
The compiler errors are the best I have seen. Slower to write than TypeScript, but when it compiles it usually works.
