import React, { useEffect, useRef } from 'react';
import { FileCode2, FileText, FlaskConical, Terminal } from 'lucide-react';
import type { RepoFile, SourceType } from '../types.ts';

interface HighlightRange {
  startLine: number;
  endLine: number;
  status?: 'verified' | 'line_drift' | 'unsupported' | 'neutral';
  label?: string;
}

interface CodeViewerProps {
  file: RepoFile | null;
  highlight?: HighlightRange | null;
  loading?: boolean;
}

function getSourceIcon(sourceType: SourceType) {
  switch (sourceType) {
    case 'code':
      return <FileCode2 className="w-4 h-4 text-slate-500 shrink-0" />;
    case 'docs':
      return <FileText className="w-4 h-4 text-slate-500 shrink-0" />;
    case 'logs':
      return <Terminal className="w-4 h-4 text-slate-500 shrink-0" />;
    case 'test':
      return <FlaskConical className="w-4 h-4 text-slate-500 shrink-0" />;
  }
}

export const CodeViewer: React.FC<CodeViewerProps> = ({ file, highlight, loading }) => {
  const lineRefs = useRef<Map<number, HTMLDivElement>>(new Map());

  useEffect(() => {
    if (!highlight || !file) return;
    const targetEl = lineRefs.current.get(highlight.startLine);
    if (targetEl) {
      targetEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }, [highlight, file]);

  if (loading) {
    return (
      <div className="h-full flex flex-col bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="px-4 py-3 border-b border-slate-200 bg-slate-50/70">
          <div className="h-4 w-48 bg-slate-200 rounded animate-pulse" />
        </div>
        <div className="p-4 space-y-2.5">
          {Array.from({ length: 12 }).map((_, idx) => (
            <div key={idx} className="h-3.5 bg-slate-100 rounded animate-pulse" style={{ width: `${65 + ((idx * 17) % 30)}%` }} />
          ))}
        </div>
      </div>
    );
  }

  if (!file) {
    return (
      <div className="h-full flex flex-col items-center justify-center bg-white border border-slate-200 rounded-lg p-8 text-center">
        <FileCode2 className="w-8 h-8 text-slate-300 mb-3" />
        <p className="text-sm font-medium text-slate-700">No source file selected</p>
        <p className="text-xs text-slate-500 mt-1 max-w-xs">
          Select a file from the sidebar or click any inline citation to inspect its exact lines.
        </p>
      </div>
    );
  }

  const lines = file.content.split('\n');

  const getHighlightClasses = (lineNum: number): string => {
    if (!highlight) return '';
    if (lineNum < highlight.startLine || lineNum > highlight.endLine) return '';
    switch (highlight.status) {
      case 'verified':
        return 'bg-emerald-50 text-emerald-950';
      case 'line_drift':
        return 'bg-amber-50 text-amber-950';
      case 'unsupported':
        return 'bg-red-50 text-red-950';
      default:
        return 'bg-blue-50 text-blue-950';
    }
  };

  const getGutterHighlightClasses = (lineNum: number): string => {
    if (!highlight) return 'text-slate-400';
    if (lineNum < highlight.startLine || lineNum > highlight.endLine) return 'text-slate-400';
    switch (highlight.status) {
      case 'verified':
        return 'text-emerald-700 font-semibold bg-emerald-100/70';
      case 'line_drift':
        return 'text-amber-700 font-semibold bg-amber-100/70';
      case 'unsupported':
        return 'text-red-700 font-semibold bg-red-100/70';
      default:
        return 'text-blue-700 font-semibold bg-blue-100/70';
    }
  };

  return (
    <div className="h-full flex flex-col bg-white border border-slate-200 rounded-lg overflow-hidden">
      <div className="px-4 py-2.5 border-b border-slate-200 bg-slate-50/80 flex items-center justify-between gap-4 shrink-0">
        <div className="flex items-center gap-2 min-w-0">
          {getSourceIcon(file.sourceType)}
          <span className="font-mono text-xs font-medium text-slate-800 truncate">{file.path}</span>
        </div>
        <div className="flex items-center gap-2 text-xs text-slate-500 tabular-nums shrink-0 whitespace-nowrap">
          <span className="capitalize">{file.sourceType}</span>
          <span aria-hidden="true">·</span>
          <span>{file.lineCount} lines</span>
          {highlight && (
            <>
              <span aria-hidden="true">·</span>
              <span className="font-mono text-slate-700 font-medium">
                L{highlight.startLine}–{highlight.endLine}
              </span>
            </>
          )}
        </div>
      </div>

      {highlight?.label && (
        <div className="px-4 py-1.5 border-b border-slate-200 bg-slate-50 text-xs text-slate-600 flex items-center justify-between gap-2 shrink-0">
          <span className="truncate">{highlight.label}</span>
          <span className="font-mono text-slate-500 tabular-nums shrink-0">
            Lines {highlight.startLine}–{highlight.endLine}
          </span>
        </div>
      )}

      <div className="flex-1 overflow-auto font-mono text-[12.5px] leading-[1.65] py-2">
        {lines.map((line, index) => {
          const lineNum = index + 1;
          return (
            <div
              key={lineNum}
              ref={(el) => {
                if (el) lineRefs.current.set(lineNum, el);
              }}
              className={`flex items-start px-3 hover:bg-slate-50 transition-colors ${getHighlightClasses(lineNum)}`}
            >
              <span
                className={`w-10 pr-3 text-right select-none tabular-nums shrink-0 ${getGutterHighlightClasses(lineNum)}`}
              >
                {lineNum}
              </span>
              <pre className="whitespace-pre-wrap break-words flex-1 min-w-0 text-slate-800">{line || ' '}</pre>
            </div>
          );
        })}
      </div>
    </div>
  );
};
