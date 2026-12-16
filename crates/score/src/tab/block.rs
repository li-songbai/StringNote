//! Duplicate an unambiguous written phrase without changing existing playback order.
use super::{
    TabBar, TabSection,
    playback::{TabPlaybackLink, ending_mask, flag, legacy_link, playback_order},
};

const MAX_BLOCK_BARS: usize = 64;
const MAX_ROUTE_BARS: usize = 4096;

fn has_open_link(bar: &TabBar) -> bool {
    (0..6).any(|string| {
        bar.notes
            .iter()
            .filter(|note| note.string_index == string && !note.fret.trim().is_empty())
            .max_by_key(|note| note.column)
            .is_some_and(|note| legacy_link(note.other.get("LinkToNext")) != TabPlaybackLink::None)
    })
}

impl TabSection {
    pub(super) fn duplicate_bar_block(
        &mut self,
        start: usize,
        end: usize,
        after: usize,
    ) -> Result<(), &'static str> {
        let count = self.bars.len();
        if start > end || end >= count || after >= count {
            return Err("请选择本谱段中有效的源小节范围和插入位置。");
        }
        let size = end - start + 1;
        if !(2..=MAX_BLOCK_BARS).contains(&size) {
            return Err("一次可复制 2 至 64 个连续小节；单小节请用「复制并追加」。");
        }
        if count.saturating_add(size) > MAX_ROUTE_BARS {
            return Err("插入后超过 4096 个小节，请先拆分谱段。");
        }
        let boundary_before_source = start.checked_sub(1).map(|i| &self.bars[i]);
        if boundary_before_source.is_some_and(has_open_link) || has_open_link(&self.bars[end]) {
            return Err("复制范围边缘有跨小节连音。请把连接两端都选进来后再复制。");
        }
        if has_open_link(&self.bars[after]) {
            return Err("插入点在跨小节连音后，请换一个插入位置。");
        }
        if self.bars[start..=end].iter().any(|bar| {
            flag(&bar.other, "RepeatStart")
                || flag(&bar.other, "RepeatEnd")
                || ending_mask(bar) != 0
        }) {
            return Err("复制范围内有反复或跳房标记。请选择不带这些标记的乐句。");
        }
        let linear = playback_order(&self.bars)?;
        if self
            .original_imported_route()
            .is_some_and(|route| route != linear)
        {
            return Err("该 Guitar Pro 谱段有独立的跳转顺序，暂不能插入小节块。");
        }
        if (start..=end).any(|source| linear.iter().filter(|&&i| i == source).count() != 1) {
            return Err("源小节处在反复、跳房范围内。请选择只播放一次的乐句。");
        }
        let last_destination = linear
            .iter()
            .rposition(|&bar| bar == after)
            .ok_or("插入点不在实际播放顺序中，请换一个位置。")?;

        // Single, atomic assignment after all validation. Reusing source ordinals would
        // leave duplicate Guitar Pro bar identities. Existing bars remain untouched.
        let insert = after + 1;
        let copies = self.bars[start..=end]
            .iter()
            .cloned()
            .map(|mut bar| {
                bar.other.remove("GpRouteOrdinal");
                bar
            })
            .collect::<Vec<_>>();
        let mut candidate = self.bars.clone();
        candidate.splice(insert..insert, copies);
        let mut expected = Vec::with_capacity(linear.len() + size);
        for (visit, old) in linear.into_iter().enumerate() {
            expected.push(old + if old >= insert { size } else { 0 });
            if visit == last_destination {
                expected.extend(insert..insert + size);
            }
        }
        if playback_order(&candidate)? != expected {
            return Err("在这里插入会改变原有反复或跳房的播放顺序。请换一个插入位置。");
        }
        self.bars = candidate;
        Ok(())
    }
}
