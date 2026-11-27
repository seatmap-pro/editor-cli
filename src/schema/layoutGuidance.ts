export const BUILD_PLACEMENT_GUIDANCE = `Section positions are explicit. Compilation, dry runs and validation do not snap
sections or measure rendered aisle clearance. CLI arc sections contain generated
seat coordinates; they do not create editor path-based transformations (PBT).`;

export const SECTION_LAYOUT_GUIDANCE = `${BUILD_PLACEMENT_GUIDANCE}

In the editor, Schema / Seat Map > Section snapping defaults to a 36 px outline gap.
The gap is configurable; 0 lets outlines touch. Measure between actual rendered
outlines, accounting for row labels, section titles and outline padding, rather
than seat centres or section bounding boxes. Default grid seat-centre spacing is 28 px.

Editor dragging supports straight, curved and PBT sections, with compatible
contacts on multiple sides. Selected sections share one correction; snapping
does not resize sections to fit an aisle. Hold Alt to bypass snapping.
The toggle and gap are browser preferences, not build-spec or schema fields.
Verify exact aisle clearance against the rendered outlines in the editor.`;
