/**
 * Opens the fastest GPU and wraps the few WebGPU chores everything else needs.
 *
 * On a laptop with two GPUs Windows hands out the slow one unless the browser
 * process is started with --force_high_performance_gpu; the desktop host does that.
 */
export class Gpu {
  static async open() {
    if (!navigator.gpu) throw new Error('This computer has no WebGPU support.');
    const adapter = await navigator.gpu.requestAdapter({ powerPreference: 'high-performance' });
    if (!adapter) throw new Error('No graphics card was found that can run the simulation.');
    const wanted = ['timestamp-query', 'float32-filterable', 'rg11b10ufloat-renderable'];
    const L = adapter.limits;
    const device = await adapter.requestDevice({
      requiredFeatures: wanted.filter((f) => adapter.features.has(f)),
      requiredLimits: {
        maxBufferSize: L.maxBufferSize,
        maxStorageBufferBindingSize: L.maxStorageBufferBindingSize,
        maxComputeWorkgroupStorageSize: L.maxComputeWorkgroupStorageSize,
        maxComputeInvocationsPerWorkgroup: L.maxComputeInvocationsPerWorkgroup,
        maxComputeWorkgroupSizeX: L.maxComputeWorkgroupSizeX,
      },
    });
    return new Gpu(adapter, device);
  }

  constructor(adapter, device) {
    this.adapter = adapter;
    this.device = device;
    this.queue = device.queue;
    this.info = adapter.info;
    this.errors = [];
    this.pending = 0;                 // submissions the GPU has not finished
    device.addEventListener('uncapturederror', (e) => {
      if (this.errors.length < 20) this.errors.push(e.error.message);
      console.error('GPU: ' + e.error.message);
    });
    this.timer = device.features.has('timestamp-query') ? new Timer(device) : null;
  }

  get name() {
    const nice = { nvidia: 'NVIDIA', amd: 'AMD', intel: 'Intel', qualcomm: 'Qualcomm' };
    const vendor = nice[this.info.vendor] || this.info.vendor || 'GPU';
    return `${vendor} ${this.info.architecture || ''}`.trim();
  }

  buffer(label, size, usage, data) {
    const b = this.device.createBuffer({
      label, size: Math.max(16, Math.ceil(size / 4) * 4),
      usage: usage | GPUBufferUsage.COPY_DST, mappedAtCreation: !!data,
    });
    if (data) {
      new Uint8Array(b.getMappedRange()).set(new Uint8Array(data.buffer, data.byteOffset, data.byteLength));
      b.unmap();
    }
    return b;
  }

  storage(label, size, data) {
    return this.buffer(label, size, GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC, data);
  }

  uniform(label, size) {
    return this.buffer(label, size, GPUBufferUsage.UNIFORM);
  }

  write(buffer, data, offset = 0) {
    this.queue.writeBuffer(buffer, offset, data);
  }

  /** Compile WGSL; a compile error names the offending line. */
  async module(label, code) {
    const module = this.device.createShaderModule({ label, code });
    const info = await module.getCompilationInfo();
    const bad = info.messages.filter((m) => m.type === 'error');
    if (bad.length) {
      const lines = code.split('\n');
      throw new Error(`Shader "${label}":\n` + bad.slice(0, 4).map((m) =>
        `  line ${m.lineNum}: ${m.message}\n    ${(lines[m.lineNum - 1] || '').trim()}`).join('\n'));
    }
    return module;
  }

  async compute(label, code, { entry = 'main', layout = 'auto' } = {}) {
    return this.device.createComputePipelineAsync({
      label, layout, compute: { module: await this.module(label, code), entryPoint: entry },
    });
  }

  /** Bind resources in binding order: buffers, texture views and samplers alike. */
  bind(pipeline, group, resources) {
    const entries = resources
      .map((r, binding) => r && ({ binding, resource: r instanceof GPUBuffer ? { buffer: r } : r }))
      .filter(Boolean);
    return this.device.createBindGroup({ layout: pipeline.getBindGroupLayout(group), entries });
  }

  submit(encoder) {
    this.queue.submit([encoder.finish()]);
    this.pending++;
    this.queue.onSubmittedWorkDone().then(() => { this.pending--; }, () => { this.pending--; });
  }

  /** Copy a buffer back to the CPU (for tests and exports; the live loop uses Readback). */
  async read(buffer, Type = Float32Array, bytes = buffer.size, offset = 0) {
    const staging = this.device.createBuffer({ size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ });
    const e = this.device.createCommandEncoder();
    e.copyBufferToBuffer(buffer, offset, staging, 0, bytes);
    this.queue.submit([e.finish()]);
    await staging.mapAsync(GPUMapMode.READ);
    const out = new Type(staging.getMappedRange().slice(0));
    staging.destroy();
    return out;
  }
}

/** A small ring of staging buffers: results arrive a frame or two later, without stalling. */
export class Readback {
  constructor(gpu, bytes, count = 3) {
    this.gpu = gpu;
    this.bytes = bytes;
    this.free = Array.from({ length: count }, () => gpu.device.createBuffer({
      size: bytes, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ,
    }));
    this.closed = false;
  }

  /** Queue a copy; returns a function to call after submit, or null when all buffers are in flight. */
  capture(encoder, source, offset = 0) {
    const staging = this.free.pop();
    if (!staging) return null;
    encoder.copyBufferToBuffer(source, offset, staging, 0, this.bytes);
    return (done) => staging.mapAsync(GPUMapMode.READ).then(() => {
      if (this.closed) return;
      const data = new Float32Array(staging.getMappedRange().slice(0));
      staging.unmap();
      this.free.push(staging);
      done(data);
    }, () => {});
  }

  destroy() {
    this.closed = true;
    this.free.forEach((b) => b.destroy());
  }
}

/** GPU stopwatch. Spans are named; results are smoothed milliseconds. */
class Timer {
  constructor(device) {
    this.max = 16;
    this.set = device.createQuerySet({ type: 'timestamp', count: this.max * 2 });
    this.resolve = device.createBuffer({ size: this.max * 16, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC });
    this.device = device;
    this.free = [0, 1, 2].map(() => device.createBuffer({ size: this.max * 16, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ }));
    this.names = [];
    this.ms = {};               // smoothed milliseconds per frame
    this.each = {};             // smoothed milliseconds per unit of work, where counted
  }

  /** Pass descriptor fragment that times one pass. */
  span(name) {
    if (this.names.length >= this.max) return undefined;
    const i = this.names.push(name) - 1;
    return { querySet: this.set, beginningOfPassWriteIndex: 2 * i, endOfPassWriteIndex: 2 * i + 1 };
  }

  /** counts: units of work done under a name this frame, e.g. { steps: 12 }. */
  finish(encoder, counts = {}) {
    const names = this.names;
    this.names = [];
    const staging = names.length ? this.free.pop() : null;
    if (!staging) return () => {};
    encoder.resolveQuerySet(this.set, 0, names.length * 2, this.resolve, 0);
    encoder.copyBufferToBuffer(this.resolve, 0, staging, 0, names.length * 16);
    return () => staging.mapAsync(GPUMapMode.READ).then(() => {
      const t = new BigUint64Array(staging.getMappedRange());
      const sum = {};
      names.forEach((n, i) => { sum[n] = (sum[n] || 0) + Math.max(0, Number(t[2 * i + 1] - t[2 * i])) / 1e6; });
      staging.unmap();
      this.free.push(staging);
      const blend = (store, n, v, w) => { store[n] = store[n] === undefined ? v : store[n] * (1 - w) + v * w; };
      for (const n in sum) {
        blend(this.ms, n, sum[n], 0.1);
        if (counts[n]) blend(this.each, n, sum[n] / counts[n], 0.15);
      }
    }, () => {});
  }
}
