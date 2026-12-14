import React from 'react';
import type { VerifiedCitation } from '../types.ts';

interface MarkdownWithCitationsProps {
  markdown: string;
  citations: VerifiedCitation[];
  onSelectCitation: (citation: VerifiedCitation) => void;
}

const CITATION_REGEX = /\[([a-zA-Z0-9_./-]+):(\d+)(?:-(\d+))?\]/g;

function renderInlineSegments(
  text: string,
  citations: VerifiedCitation[],
  onSelectCitation: (citation: VerifiedCitation) => void,
): React.ReactNode[] {
  const nodes: React.ReactNode[] = [];
  let lastIdx = 0;
  let match: RegExpExecArray | null;

  CITATION_REGEX.lastIndex = 0;
  while ((match = CITATION_REGEX.exec(text)) !== null) {
    if (match.index > lastIdx) {
      nodes.push(renderInlineCodeAndBold(text.slice(lastIdx, match.index), `txt-${lastIdx}`));
    }

    const filePath = match[1];
    const startLine = Number(match[2]);
    const endLine = Number(match[3] ?? match[2]);

    const matchedCitation =
      citations.find(
        (c) =>
          c.filePath === filePath &&
          c.startLine <= endLine &&
          startLine <= c.endLine,
      ) ?? {
        id: `inline-${filePath}-${startLine}`,
        filePath,
        startLine,
        endLine,
        sourceType: 'code',
        claimExcerpt: 'Inline citation reference',
        quotedSnippet: '',
        status: 'verified',
        verificationNote: 'Inline reference',
      };

    const statusStyle =
      matchedCitation.status === 'verified'
        ? 'text-blue-700 bg-blue-50 hover:bg-blue-100 border-blue-200'
        : matchedCitation.status === 'line_drift'
          ? 'text-amber-800 bg-amber-50 hover:bg-amber-100 border-amber-200'
          : 'text-red-800 bg-red-50 hover:bg-red-100 border-red-200';

    nodes.push(
      <button
        key={`cit-${match.index}`}
        type="button"
        onClick={() => onSelectCitation(matchedCitation)}
        className={`inline-flex items-center font-mono text-[11.5px] font-medium px-1.5 py-0.5 mx-0.5 rounded border transition-colors cursor-pointer align-baseline ${statusStyle}`}
        title={matchedCitation.verificationNote}
      >
        {filePath}:{startLine}
        {endLine !== startLine ? `–${endLine}` : ''}
      </button>,
    );

    lastIdx = match.index + match[0].length;
  }

  if (lastIdx < text.length) {
    nodes.push(renderInlineCodeAndBold(text.slice(lastIdx), `txt-end-${lastIdx}`));
  }

  return nodes;
}

function renderInlineCodeAndBold(segment: string, keyPrefix: string): React.ReactNode {
  const parts = segment.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return (
    <React.Fragment key={keyPrefix}>
      {parts.map((part, i) => {
        if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
          return (
            <code
              key={i}
              className="font-mono text-[12.5px] bg-slate-100 text-slate-800 px-1 py-0.5 rounded"
            >
              {part.slice(1, -1)}
            </code>
          );
        }
        if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
          return (
            <strong key={i} className="font-semibold text-slate-900">
              {part.slice(2, -2)}
            </strong>
          );
        }
        return <React.Fragment key={i}>{part}</React.Fragment>;
      })}
    </React.Fragment>
  );
}

export const MarkdownWithCitations: React.FC<MarkdownWithCitationsProps> = ({
  markdown,
  citations,
  onSelectCitation,
}) => {
  const lines = markdown.split('\n');
  const blocks: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.trimStart().startsWith('```')) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].trimStart().startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      blocks.push(
        <pre
          key={`code-${i}`}
          className="my-3 p-3 bg-slate-900 text-slate-100 rounded-md font-mono text-xs overflow-x-auto leading-relaxed"
        >
          <code>{codeLines.join('\n')}</code>
        </pre>,
      );
      i += 1;
      continue;
    }

    if (/^###\s+/.test(line)) {
      blocks.push(
        <h4 key={`h3-${i}`} className="text-sm font-semibold text-slate-900 mt-4 mb-1.5">
          {renderInlineSegments(line.replace(/^###\s+/, ''), citations, onSelectCitation)}
        </h4>,
      );
      i += 1;
      continue;
    }

    if (/^##\s+/.test(line) || /^#\s+/.test(line)) {
      blocks.push(
        <h3 key={`h2-${i}`} className="text-base font-semibold text-slate-900 mt-4 mb-2">
          {renderInlineSegments(line.replace(/^#{1,2}\s+/, ''), citations, onSelectCitation)}
        </h3>,
      );
      i += 1;
      continue;
    }

    if (/^\s*[-*]\s+/.test(line) || /^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      const isOrdered = /^\s*\d+\.\s+/.test(line);
      while (
        i < lines.length &&
        (isOrdered ? /^\s*\d+\.\s+/.test(lines[i]) : /^\s*[-*]\s+/.test(lines[i]))
      ) {
        items.push(lines[i].replace(/^\s*(?:[-*]|\d+\.)\s+/, ''));
        i += 1;
      }
      const ListTag = isOrdered ? 'ol' : 'ul';
      blocks.push(
        <ListTag
          key={`list-${i}`}
          className={`my-2 pl-5 space-y-1.5 text-[14.5px] leading-relaxed text-slate-700 ${
            isOrdered ? 'list-decimal' : 'list-disc'
          }`}
        >
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineSegments(item, citations, onSelectCitation)}</li>
          ))}
        </ListTag>,
      );
      continue;
    }

    if (!line.trim()) {
      i += 1;
      continue;
    }

    blocks.push(
      <p key={`p-${i}`} className="my-2 text-[14.5px] leading-[1.65] text-slate-700">
        {renderInlineSegments(line, citations, onSelectCitation)}
      </p>,
    );
    i += 1;
  }

  return <div className="space-y-1">{blocks}</div>;
};
