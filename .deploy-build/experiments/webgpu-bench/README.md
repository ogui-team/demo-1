WebGPU Bench: SoA + Instanced Indirect Draw

Minimal experiment:
- SoA layout using ArrayBuffer/Float32Array (1000 dummy entities)
- WebGPU instanced indirect draw (quad 6 vertices)
- WGSL shaders
- CPU update + instance buffer upload

Dev:
- npm install
- npm run dev (http://localhost:5173)
- Requires WebGPU in browser

Build:
- npm run build
