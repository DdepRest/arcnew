export interface Arc098PipelineFlags {
  singleResolveMsaa: boolean;
  fusedPostFxOutput: boolean;
  gtaoViewportScissor: boolean;
}

const DEFAULT_ARC098_PIPELINE_FLAGS: Readonly<Arc098PipelineFlags> = {
  singleResolveMsaa: true,
  fusedPostFxOutput: true,
  gtaoViewportScissor: true,
};

export const ARC098_PIPELINE_FLAGS: Arc098PipelineFlags = {
  ...DEFAULT_ARC098_PIPELINE_FLAGS,
};

export function getArc098PipelineFlags(): Arc098PipelineFlags {
  return { ...ARC098_PIPELINE_FLAGS };
}

export function setArc098PipelineFlags(patch: Partial<Arc098PipelineFlags>): Arc098PipelineFlags {
  if (typeof patch.singleResolveMsaa === 'boolean') {
    ARC098_PIPELINE_FLAGS.singleResolveMsaa = patch.singleResolveMsaa;
  }
  if (typeof patch.fusedPostFxOutput === 'boolean') {
    ARC098_PIPELINE_FLAGS.fusedPostFxOutput = patch.fusedPostFxOutput;
  }
  if (typeof patch.gtaoViewportScissor === 'boolean') {
    ARC098_PIPELINE_FLAGS.gtaoViewportScissor = patch.gtaoViewportScissor;
  }
  return getArc098PipelineFlags();
}

export function resetArc098PipelineFlags(): Arc098PipelineFlags {
  ARC098_PIPELINE_FLAGS.singleResolveMsaa = DEFAULT_ARC098_PIPELINE_FLAGS.singleResolveMsaa;
  ARC098_PIPELINE_FLAGS.fusedPostFxOutput = DEFAULT_ARC098_PIPELINE_FLAGS.fusedPostFxOutput;
  ARC098_PIPELINE_FLAGS.gtaoViewportScissor = DEFAULT_ARC098_PIPELINE_FLAGS.gtaoViewportScissor;
  return getArc098PipelineFlags();
}
