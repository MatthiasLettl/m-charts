# Third-Party Notices

`@matthiaslettl/m-charts` has no runtime npm dependencies. Its embedded
WebAssembly aggregation module is compiled from `packages/m-charts-wasm` with
Rust 1.98.1 and contains code from the following projects. All are
dual-licensed under MIT or Apache-2.0; they are used here under the MIT license
reproduced below.

| Component | Version | License |
| --- | --- | --- |
| [smallvec](https://github.com/servo/rust-smallvec) | 1.15.2 | MIT OR Apache-2.0 |
| [Rust standard library](https://github.com/rust-lang/rust) (`std`, `core`, `alloc`) | 1.98.1 | MIT OR Apache-2.0 |
| [hashbrown](https://github.com/rust-lang/hashbrown), used by `std::collections::HashMap` | 0.17.1 | MIT OR Apache-2.0 |
| [dlmalloc](https://github.com/alexcrichton/dlmalloc-rs), the `wasm32` allocator in `std` | 0.2.13 | MIT OR Apache-2.0 |

## MIT License

- Copyright (c) 2018 The Servo Project Developers (smallvec)
- Copyright (c) The Rust Project Contributors (Rust standard library)
- Copyright (c) 2016 Amanieu d'Antras (hashbrown)
- Copyright (c) 2014 Alex Crichton (dlmalloc)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
