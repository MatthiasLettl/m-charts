// TypeScript 5 has no WebGPU declarations in lib.dom. TypeScript 6 and later
// ship them, and loading @webgpu/types there would declare them twice.
/// <reference types="@webgpu/types" />
export {};
