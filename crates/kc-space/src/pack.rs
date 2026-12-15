use crate::model::{CloudStatus, PackedBubble, SpaceNode};

/// Packs child SpaceNodes into non-overlapping power-scaled circles in normalized space
/// centered around `(0.0, 0.0)` and rescaled to fit cleanly within a `[-1.0, 1.0]` box.
pub fn pack_bubbles(nodes: &[SpaceNode], max_bubbles: usize) -> Vec<PackedBubble> {
    let total_bytes: u64 = nodes.iter().map(|n| n.physical_bytes).sum();
    if total_bytes == 0 || nodes.is_empty() {
        return Vec::new();
    }

    let mut sorted: Vec<&SpaceNode> = nodes.iter().filter(|n| n.physical_bytes > 0).collect();
    sorted.sort_by(|a, b| b.physical_bytes.cmp(&a.physical_bytes));

    let cap = max_bubbles.clamp(4, 32);
    let mut visible: Vec<PackedBubble> = Vec::new();
    let mut aggregate_bytes = 0u64;
    let mut aggregate_count = 0usize;

    for (idx, node) in sorted.iter().enumerate() {
        let share = node.physical_bytes as f64 / total_bytes as f64;
        if idx < cap && (idx < 6 || share >= 0.012) {
            // Power-scaled radius (0.42 exponent) keeps smaller meaningful folders legible
            // while preserving visual proportionality for multi-GB giants.
            let radius = (share.powf(0.42)).clamp(0.11, 0.65);
            visible.push(PackedBubble {
                id: format!("b-{idx}"),
                name: node.name.clone(),
                path: node.path.clone(),
                bytes: node.physical_bytes,
                share,
                x: 0.0,
                y: 0.0,
                radius,
                is_dir: node.is_dir,
                is_protected: node.is_protected,
                cloud_status: node.cloud_status,
                offload_candidate: node.offload_candidate,
                is_aggregate: false,
                child_count: node.children.len(),
            });
        } else {
            aggregate_bytes = aggregate_bytes.saturating_add(node.physical_bytes);
            aggregate_count += 1;
        }
    }

    if aggregate_bytes > 0 && aggregate_count > 0 {
        let share = aggregate_bytes as f64 / total_bytes as f64;
        visible.push(PackedBubble {
            id: "b-smaller".to_string(),
            name: format!("{aggregate_count} smaller items"),
            path: String::new(),
            bytes: aggregate_bytes,
            share,
            x: 0.0,
            y: 0.0,
            radius: (share.powf(0.42)).clamp(0.10, 0.34),
            is_dir: false,
            is_protected: false,
            cloud_status: CloudStatus::NotCloud,
            offload_candidate: false,
            is_aggregate: true,
            child_count: aggregate_count,
        });
    }

    place_front_chain(&mut visible);
    normalize_bounds(&mut visible);
    visible
}

fn place_front_chain(bubbles: &mut [PackedBubble]) {
    let gap = 0.018;
    if bubbles.is_empty() {
        return;
    }
    bubbles[0].x = 0.0;
    bubbles[0].y = 0.0;

    if bubbles.len() == 1 {
        return;
    }
    bubbles[1].x = bubbles[0].radius + bubbles[1].radius + gap;
    bubbles[1].y = 0.0;

    for i in 2..bubbles.len() {
        let r = bubbles[i].radius;
        let mut best: Option<(f64, f64, f64)> = None;

        // Try tangent placements against all pairs of already-placed circles and pick
        // the closest non-overlapping candidate to the origin for tight organic packing.
        for a in 0..i {
            for b in (a + 1)..i {
                for (cx, cy) in tangent_candidates(
                    bubbles[a].x,
                    bubbles[a].y,
                    bubbles[a].radius + r + gap,
                    bubbles[b].x,
                    bubbles[b].y,
                    bubbles[b].radius + r + gap,
                ) {
                    if !overlaps_any(bubbles, i, cx, cy, r, gap * 0.5) {
                        let dist2 = cx * cx + cy * cy;
                        if best.is_none_or(|(_, _, bd)| dist2 < bd) {
                            best = Some((cx, cy, dist2));
                        }
                    }
                }
            }
        }

        // Golden-angle spiral fallback guarantees placement even in extreme radius ratios.
        let (x, y) = match best {
            Some((cx, cy, _)) => (cx, cy),
            None => spiral_place(bubbles, i, r, gap),
        };
        bubbles[i].x = x;
        bubbles[i].y = y;
    }
}

fn tangent_candidates(
    x0: f64,
    y0: f64,
    r0: f64,
    x1: f64,
    y1: f64,
    r1: f64,
) -> Vec<(f64, f64)> {
    let dx = x1 - x0;
    let dy = y1 - y0;
    let d = (dx * dx + dy * dy).sqrt();
    if d < 1e-9 || d > r0 + r1 || d < (r0 - r1).abs() {
        return Vec::new();
    }
    let a = (r0 * r0 - r1 * r1 + d * d) / (2.0 * d);
    let h_sq = (r0 * r0 - a * a).max(0.0);
    let h = h_sq.sqrt();
    let xm = x0 + a * dx / d;
    let ym = y0 + a * dy / d;
    let rx = -dy * (h / d);
    let ry = dx * (h / d);
    vec![(xm + rx, ym + ry), (xm - rx, ym - ry)]
}

fn overlaps_any(
    bubbles: &[PackedBubble],
    count: usize,
    x: f64,
    y: f64,
    r: f64,
    min_gap: f64,
) -> bool {
    for b in &bubbles[..count] {
        let dx = b.x - x;
        let dy = b.y - y;
        let min_dist = b.radius + r + min_gap;
        if dx * dx + dy * dy < min_dist * min_dist - 1e-6 {
            return true;
        }
    }
    false
}

fn spiral_place(bubbles: &[PackedBubble], count: usize, r: f64, gap: f64) -> (f64, f64) {
    let golden = 2.399963229728653;
    for step in 1..1200 {
        let angle = step as f64 * golden;
        let dist = 0.08 * (step as f64).sqrt();
        let x = dist * angle.cos();
        let y = dist * angle.sin();
        if !overlaps_any(bubbles, count, x, y, r, gap) {
            return (x, y);
        }
    }
    (0.0, 0.0)
}

fn normalize_bounds(bubbles: &mut [PackedBubble]) {
    let mut min_x = f64::INFINITY;
    let mut max_x = f64::NEG_INFINITY;
    let mut min_y = f64::INFINITY;
    let mut max_y = f64::NEG_INFINITY;

    for b in bubbles.iter() {
        min_x = min_x.min(b.x - b.radius);
        max_x = max_x.max(b.x + b.radius);
        min_y = min_y.min(b.y - b.radius);
        max_y = max_y.max(b.y + b.radius);
    }

    let cx = (min_x + max_x) * 0.5;
    let cy = (min_y + max_y) * 0.5;
    let span = (max_x - min_x).max(max_y - min_y).max(1e-6);
    let scale = 1.88 / span;

    for b in bubbles.iter_mut() {
        b.x = (b.x - cx) * scale;
        b.y = (b.y - cy) * scale;
        b.radius *= scale;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn node(name: &str, bytes: u64) -> SpaceNode {
        SpaceNode {
            path: format!("/tmp/{name}"),
            name: name.into(),
            physical_bytes: bytes,
            logical_bytes: bytes,
            file_count: 1,
            dir_count: 0,
            is_dir: true,
            is_protected: false,
            cloud_status: CloudStatus::NotCloud,
            offload_candidate: false,
            children: vec![],
        }
    }

    #[test]
    fn packs_bubbles_without_overlap() {
        let nodes = vec![
            node("Library", 48_000_000_000),
            node("Pictures", 11_000_000_000),
            node("Music", 11_000_000_000),
            node("code", 6_700_000_000),
            node(".t3", 3_600_000_000),
            node("Downloads", 2_200_000_000),
            node(".frontier", 1_900_000_000),
        ];
        let packed = pack_bubbles(&nodes, 16);
        assert_eq!(packed.len(), 7);
        for i in 0..packed.len() {
            for j in (i + 1)..packed.len() {
                let dx = packed[i].x - packed[j].x;
                let dy = packed[i].y - packed[j].y;
                let dist = (dx * dx + dy * dy).sqrt();
                assert!(
                    dist + 1e-4 >= packed[i].radius + packed[j].radius,
                    "bubbles {i} and {j} overlapped"
                );
            }
        }
    }
}
