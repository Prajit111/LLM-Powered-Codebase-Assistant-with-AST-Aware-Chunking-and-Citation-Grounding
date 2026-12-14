import React from 'react';
import { AlertTriangle, CheckCircle2, Layers, Scissors } from 'lucide-react';
import type { CodeChunk, RepoFile } from '../types.ts';
import { CodeViewer } from './CodeViewer.tsx';

interface ChunkInspectorViewProps {
  file: RepoFile | null;
  astChunks: CodeChunk[];
  fixedChunks: CodeChunk[];
  selectedChunk: CodeChunk | null;
  onSelectChunk: (chunk: CodeChunk) => void;
  repoAstCount: number;
  repoFixedCount: number;
  repoBrokenFixedCount: number;
}

export const ChunkInspectorView: React.FC<ChunkInspectorViewProps> = ({
  file,
  astChunks,
  fixedChunks,
  selectedChunk,
  onSelectChunk,
  repoAstCount,
  repoFixedCount,
  repoBrokenFixedCount,
}) => {
  const fileBrokenCount = fixedChunks.filter((c) => !c.isIntactBoundary).length;

  return (
    <div className="h-full flex flex-col gap-4 min-h-0">
      {/* Top comparison summary strip */}
      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 shrink-0">
        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
          <div className="text-xs text-slate-500">AST-Aware Chunks (Repository)</div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-xl font-semibold text-slate-900 tabular-nums">{repoAstCount}</span>
            <span className="text-xs text-emerald-700 font-medium inline-flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5" />
              100% boundary intact
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
          <div className="text-xs text-slate-500">Fixed-Size Windows (Repository)</div>
          <div className="mt-1 flex items-baseline justify-between gap-2">
            <span className="text-xl font-semibold text-slate-900 tabular-nums">{repoFixedCount}</span>
            <span className="text-xs text-amber-700 font-medium inline-flex items-center gap-1 tabular-nums">
              <AlertTriangle className="w-3.5 h-3.5" />
              {repoBrokenFixedCount} split mid-node or detached
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
          <div className="text-xs text-slate-500">Active File Comparison</div>
          <div className="mt-1 flex items-baseline justify-between gap-2 min-w-0">
            <span className="font-mono text-xs font-semibold text-slate-900 truncate">
              {file ? file.path : 'Select a file'}
            </span>
            {file && (
              <span className="text-xs text-slate-600 tabular-nums shrink-0">
                {astChunks.length} AST vs. {fixedChunks.length} Fixed ({fileBrokenCount} broken)
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Main 3-column structural comparison + live code highlight */}
      <div className="flex-1 grid grid-cols-1 lg:grid-cols-12 gap-4 min-h-0">
        {/* Column 1: AST-Aware Chunks */}
        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg flex flex-col min-h-0 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/80 flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2">
              <Layers className="w-4 h-4 text-blue-600" />
              <h3 className="text-sm font-semibold text-slate-900">AST-Aware Chunks</h3>
            </div>
            <span className="text-xs text-slate-500 tabular-nums">{astChunks.length} nodes</span>
          </div>

          <div className="flex-1 overflow-auto divide-y divide-slate-100">
            {astChunks.map((chunk) => {
              const isSelected = selectedChunk?.id === chunk.id;
              return (
                <button
                  key={chunk.id}
                  type="button"
                  onClick={() => onSelectChunk(chunk)}
                  className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                    isSelected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-slate-900 truncate">
                      {chunk.symbolName}
                    </span>
                    <span className="font-mono text-xs text-slate-500 tabular-nums shrink-0">
                      L{chunk.startLine}–{chunk.endLine}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-xs text-slate-500 tabular-nums">
                    <span>{chunk.nodeKind}</span>
                    <span aria-hidden="true">·</span>
                    <span>{chunk.tokenCount} tokens</span>
                    {chunk.importsHeader && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span className="text-blue-700">imports pinned</span>
                      </>
                    )}
                  </div>
                  <div className="mt-1.5 flex items-center gap-1.5 text-xs text-emerald-700">
                    <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">{chunk.boundaryNote}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Column 2: Fixed-Size Baseline Chunks */}
        <div className="lg:col-span-4 bg-white border border-slate-200 rounded-lg flex flex-col min-h-0 overflow-hidden">
          <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/80 flex items-center justify-between gap-2 shrink-0">
            <div className="flex items-center gap-2">
              <Scissors className="w-4 h-4 text-slate-500" />
              <h3 className="text-sm font-semibold text-slate-900">Fixed-Size Baseline</h3>
            </div>
            <span className="text-xs text-slate-500 tabular-nums">{fixedChunks.length} windows</span>
          </div>

          <div className="flex-1 overflow-auto divide-y divide-slate-100">
            {fixedChunks.map((chunk) => {
              const isSelected = selectedChunk?.id === chunk.id;
              return (
                <button
                  key={chunk.id}
                  type="button"
                  onClick={() => onSelectChunk(chunk)}
                  className={`w-full text-left px-4 py-3 transition-colors cursor-pointer ${
                    isSelected ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-semibold text-slate-900 truncate">
                      {chunk.symbolName}
                    </span>
                    <span className="font-mono text-xs text-slate-500 tabular-nums shrink-0">
                      L{chunk.startLine}–{chunk.endLine}
                    </span>
                  </div>
                  <div className="mt-1 flex items-center gap-2 text-xs text-slate-500 tabular-nums">
                    <span>Sliding Window</span>
                    <span aria-hidden="true">·</span>
                    <span>{chunk.tokenCount} tokens</span>
                  </div>
                  <div
                    className={`mt-1.5 flex items-center gap-1.5 text-xs ${
                      chunk.isIntactBoundary ? 'text-emerald-700' : 'text-amber-700'
                    }`}
                  >
                    {chunk.isIntactBoundary ? (
                      <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                    ) : (
                      <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                    )}
                    <span className="truncate">{chunk.boundaryNote}</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>

        {/* Column 3: Source Viewer highlighting the selected chunk */}
        <div className="lg:col-span-4 min-h-0">
          <CodeViewer
            file={file}
            highlight={
              selectedChunk
                ? {
                    startLine: selectedChunk.startLine,
                    endLine: selectedChunk.endLine,
                    status: selectedChunk.isIntactBoundary ? 'verified' : 'line_drift',
                    label: `${selectedChunk.strategy.toUpperCase()} · ${selectedChunk.symbolName} — ${selectedChunk.boundaryNote}`,
                  }
                : null
            }
          />
        </div>
      </div>
    </div>
  );
};
