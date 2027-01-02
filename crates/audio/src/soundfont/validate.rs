use rustysynth::SoundFont;
use std::{io::Cursor, sync::Arc};

pub const MAX_CUSTOM_SOUNDFONT_BYTES: usize = 64 * 1024 * 1024;

#[derive(Clone)]
pub struct CustomSoundFont(pub(super) Arc<SoundFont>);

impl CustomSoundFont {
    pub fn as_soundfont(&self) -> &Arc<SoundFont> {
        &self.0
    }
}

fn read_u16_le(bytes: &[u8], offset: usize) -> Option<u16> {
    Some(u16::from_le_bytes(bytes.get(offset..offset + 2)?.try_into().ok()?))
}

fn read_u32_le(bytes: &[u8], offset: usize) -> Option<u32> {
    Some(u32::from_le_bytes(bytes.get(offset..offset + 4)?.try_into().ok()?))
}

pub(super) fn validate_sf2_structure(data: &[u8]) -> Result<(), String> {
    let bad = || "SoundFont 文件结构损坏或不受支持。".to_string();
    let mut smpl_samples: Option<u64> = None;
    let mut phdr: Option<&[u8]> = None;
    let mut pbag: Option<&[u8]> = None;
    let mut pmod: Option<&[u8]> = None;
    let mut pgen: Option<&[u8]> = None;
    let mut inst: Option<&[u8]> = None;
    let mut ibag: Option<&[u8]> = None;
    let mut imod: Option<&[u8]> = None;
    let mut igen: Option<&[u8]> = None;
    let mut shdr: Option<&[u8]> = None;

    let mut pos = 12_usize;
    while pos < data.len() {
        let id = data.get(pos..pos + 4).ok_or_else(bad)?;
        let size = read_u32_le(data, pos + 4).ok_or_else(bad)? as usize;
        let payload_start = pos.checked_add(8).ok_or_else(bad)?;
        let payload_end = payload_start.checked_add(size).ok_or_else(bad)?;
        if payload_end > data.len() {
            return Err(bad());
        }
        if id == b"LIST" {
            let list_type = data.get(payload_start..payload_start + 4).ok_or_else(bad)?;
            let mut sub = payload_start + 4;
            while sub < payload_end {
                let sub_id = data.get(sub..sub + 4).ok_or_else(bad)?;
                let sub_size = read_u32_le(data, sub + 4).ok_or_else(bad)? as usize;
                let sub_start = sub.checked_add(8).ok_or_else(bad)?;
                let sub_end = sub_start.checked_add(sub_size).ok_or_else(bad)?;
                if sub_end > payload_end {
                    return Err(bad());
                }
                let slice = &data[sub_start..sub_end];
                match (list_type, sub_id) {
                    (b"sdta", b"smpl") => {
                        if !sub_size.is_multiple_of(2) || sub_size == 0 {
                            return Err(bad());
                        }
                        smpl_samples = Some((sub_size / 2) as u64);
                    }
                    (b"pdta", b"phdr") => phdr = Some(slice),
                    (b"pdta", b"pbag") => pbag = Some(slice),
                    (b"pdta", b"pmod") => pmod = Some(slice),
                    (b"pdta", b"pgen") => pgen = Some(slice),
                    (b"pdta", b"inst") => inst = Some(slice),
                    (b"pdta", b"ibag") => ibag = Some(slice),
                    (b"pdta", b"imod") => imod = Some(slice),
                    (b"pdta", b"igen") => igen = Some(slice),
                    (b"pdta", b"shdr") => shdr = Some(slice),
                    _ => {}
                }
                sub = sub_end.checked_add(sub_size & 1).ok_or_else(bad)?;
            }
        }
        pos = payload_end.checked_add(size & 1).ok_or_else(bad)?;
    }

    let smpl_samples = smpl_samples.ok_or_else(bad)?;
    let (phdr, pbag, pmod, pgen, inst, ibag, imod, igen, shdr) = (
        phdr.ok_or_else(bad)?,
        pbag.ok_or_else(bad)?,
        pmod.ok_or_else(bad)?,
        pgen.ok_or_else(bad)?,
        inst.ok_or_else(bad)?,
        ibag.ok_or_else(bad)?,
        imod.ok_or_else(bad)?,
        igen.ok_or_else(bad)?,
        shdr.ok_or_else(bad)?,
    );
    if !phdr.len().is_multiple_of(38)
        || !pbag.len().is_multiple_of(4)
        || !pmod.len().is_multiple_of(10)
        || !pgen.len().is_multiple_of(4)
        || !inst.len().is_multiple_of(22)
        || !ibag.len().is_multiple_of(4)
        || !imod.len().is_multiple_of(10)
        || !igen.len().is_multiple_of(4)
        || !shdr.len().is_multiple_of(46)
    {
        return Err(bad());
    }
    let phdr_n = phdr.len() / 38;
    let pbag_n = pbag.len() / 4;
    let pmod_n = pmod.len() / 10;
    let pgen_n = pgen.len() / 4;
    let inst_n = inst.len() / 22;
    let ibag_n = ibag.len() / 4;
    let imod_n = imod.len() / 10;
    let igen_n = igen.len() / 4;
    let shdr_n = shdr.len() / 46;
    if phdr_n < 2 || pbag_n < 1 || inst_n < 2 || ibag_n < 1 || shdr_n < 2 {
        return Err(bad());
    }
    let check_monotonic = |table: &[u8], stride: usize, field_offset: usize, limit: usize| -> Result<(), String> {
        let mut prev = 0_usize;
        for record in table.chunks_exact(stride) {
            let value = usize::from(read_u16_le(record, field_offset).ok_or_else(bad)?);
            if value < prev || value > limit {
                return Err(bad());
            }
            prev = value;
        }
        Ok(())
    };
    check_monotonic(phdr, 38, 24, pbag_n)?;
    check_monotonic(pbag, 4, 0, pgen_n)?;
    check_monotonic(pbag, 4, 2, pmod_n)?;
    check_monotonic(inst, 22, 20, ibag_n)?;
    check_monotonic(ibag, 4, 0, igen_n)?;
    check_monotonic(ibag, 4, 2, imod_n)?;

    for record in shdr.as_chunks::<46>().0.iter().take(shdr_n - 1) {
        let start = u64::from(read_u32_le(record, 20).ok_or_else(bad)?);
        let end = u64::from(read_u32_le(record, 24).ok_or_else(bad)?);
        let loop_start = u64::from(read_u32_le(record, 28).ok_or_else(bad)?);
        let loop_end = u64::from(read_u32_le(record, 32).ok_or_else(bad)?);
        let sample_rate = read_u32_le(record, 36).ok_or_else(bad)?;
        let sample_type = read_u16_le(record, 44).ok_or_else(bad)?;
        // ROM samples (bit 15 set) are unsupported by rustysynth.
        if sample_type & 0x8000 != 0 {
            return Err(bad());
        }
        if !(4_000..=192_000).contains(&sample_rate) || start > end || end > smpl_samples {
            return Err(bad());
        }
        if (loop_start != 0 || loop_end != 0) && (loop_start > loop_end || loop_end > smpl_samples) {
            return Err(bad());
        }
    }
    Ok(())
}

impl CustomSoundFont {
    pub fn parse(bytes: &[u8]) -> Result<Self, String> {
        if bytes.len() < 12 || bytes.len() > MAX_CUSTOM_SOUNDFONT_BYTES
            || bytes.get(..4) != Some(b"RIFF") || bytes.get(8..12) != Some(b"sfbk")
        {
            return Err("请选择 64 MiB 以内的有效 SoundFont 2 文件。".into());
        }
        let length = u32::from_le_bytes(bytes[4..8].try_into().unwrap()) as usize;
        let end = length.checked_add(8).filter(|end| (12..=bytes.len()).contains(end))
            .ok_or("SoundFont 文件数据不完整。")?;
        validate_sf2_structure(&bytes[..end])?;
        let soundfont = SoundFont::new(&mut Cursor::new(&bytes[..end]))
            .map_err(|error| error.to_string())?;
        if !soundfont.get_presets().iter().any(|preset| (0..128).contains(&preset.get_bank_number())) {
            return Err("SoundFont 中没有可试听的乐器预设。".into());
        }
        Ok(Self(Arc::new(soundfont)))
    }
}
