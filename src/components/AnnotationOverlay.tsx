import { useId } from 'react';
import type { Annotation, Lang, Panel, PanelRect } from '../types';
import { annotationScope, annotationsForLang } from '../../shared/annotations.ts';
import { annotationGuides, renderShape, useAnnotationBox } from './AnnotationLayer';

type Props = {
  annotations: Annotation[];
  panels: Panel[];
  /** Visible crop of the page in normalized page coordinates. */
  rect: PanelRect;
  visible?: boolean;
  /** Language lane of this pane; marks drawn in other lanes are hidden. */
  lang?: Lang;
};

/** Reuse the editor's geometry without any of its pointer handlers or hit targets. */
export function AnnotationOverlay({ annotations, panels, rect, visible = true, lang }: Props) {
  const shown = visible ? annotationsForLang(annotations, lang) : [];
  const { svgRef, box } = useAnnotationBox(shown.length > 0);
  const mosaicId = useId();
  if (!shown.length) return null;
  const marks = shown.map((annotation) => ({ annotation, scope: annotationScope(annotation, panels) }));

  return (
    <svg ref={svgRef} className="ann-crop" aria-hidden="true">
      <defs>
        <pattern id={mosaicId} width="10" height="10" patternUnits="userSpaceOnUse">
          <rect width="10" height="10" fill="#9aa0a6" />
          <rect width="5" height="5" fill="#6b7280" />
          <rect x="5" y="5" width="5" height="5" fill="#6b7280" />
        </pattern>
      </defs>
      {marks.map(({ annotation, scope }) => annotationGuides(annotation, scope, box, rect))}
      {marks.map(({ annotation, scope }) => (
        <g key={annotation.id}>{renderShape(annotation, scope, box, '', rect, mosaicId)}</g>
      ))}
    </svg>
  );
}
