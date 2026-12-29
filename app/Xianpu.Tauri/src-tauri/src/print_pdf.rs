use flate2::{Compression, write::ZlibEncoder};
use pdf_writer::{Content, Filter, Finish, Name, Pdf, Rect, Ref};
use std::io::{Cursor, Write};
use tauri::ipc::{Request, Response};

const A4_WIDTH: f32 = 210.0 * 72.0 / 25.4;
const A4_HEIGHT: f32 = 297.0 * 72.0 / 25.4;
const MAX_PDF_INPUT: usize = 64 * 1024 * 1024;
const MAX_PAGES: usize = 256;

#[tauri::command(async)]
pub fn render_pdf(request: Request<'_>) -> Result<Response, String> {
    let bytes = crate::upload(&request, MAX_PDF_INPUT)?;
    Ok(Response::new(build_pdf(&bytes)?))
}

fn build_pdf(mut bytes: &[u8]) -> Result<Vec<u8>, String> {
    if bytes.is_empty() || bytes.len() > MAX_PDF_INPUT {
        return Err("A4 页面数据为空或超过 64 MiB。".into());
    }
    let mut pdf = Pdf::new();
    let catalog = Ref::new(1);
    let tree = Ref::new(2);
    let mut pages = Vec::new();
    pdf.catalog(catalog).pages(tree);
    while !bytes.is_empty() {
        if pages.len() >= MAX_PAGES {
            return Err("PDF 超过 256 页。".into());
        }
        let (prefix, rest) = bytes
            .split_first_chunk::<4>()
            .ok_or("A4 页面数据不完整。")?;
        let len = u32::from_le_bytes(*prefix) as usize;
        let (png, remaining) = rest.split_at_checked(len).ok_or("A4 页面数据不完整。")?;
        bytes = remaining;

        let (width, height, rgb) = encode_image(png)?;
        let page_id = Ref::new((pages.len() as i32) * 3 + 3);
        let image_ref = Ref::new(page_id.get() + 1);
        let content_ref = Ref::new(page_id.get() + 2);
        let image_name = Name(b"Score");
        let mut image = pdf.image_xobject(image_ref, &rgb);
        image.filter(Filter::FlateDecode);
        image
            .width(width as i32)
            .height(height as i32)
            .bits_per_component(8)
            .color_space()
            .device_rgb();
        image.finish();
        let mut page = pdf.page(page_id);
        page.parent(tree)
            .media_box(Rect::new(0.0, 0.0, A4_WIDTH, A4_HEIGHT))
            .contents(content_ref);
        page.resources().x_objects().pair(image_name, image_ref);
        page.finish();
        let mut content = Content::new();
        content.transform([A4_WIDTH, 0.0, 0.0, A4_HEIGHT, 0.0, 0.0]);
        content.x_object(image_name);
        pdf.stream(content_ref, &content.finish());
        pages.push(page_id);
    }
    pdf.pages(tree).count(pages.len() as i32).kids(pages);
    Ok(pdf.finish())
}

fn encode_image(bytes: &[u8]) -> Result<(u32, u32, Vec<u8>), String> {
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::normalize_to_color8());
    let mut reader = decoder.read_info().map_err(|error| error.to_string())?;
    let (width, height) = reader.info().size();
    if width == 0
        || u64::from(width) * 297 != u64::from(height) * 210
        || u64::from(width) * u64::from(height) > 10_000_000
        || reader.info().animation_control.is_some()
    {
        return Err("PDF 页面图像的尺寸或格式无效。".into());
    }
    let size = reader
        .output_buffer_size()
        .ok_or("无法读取 A4 页面图像。")?;
    let mut raster = vec![0; size];
    let frame = reader
        .next_frame(&mut raster)
        .map_err(|error| error.to_string())?;
    let mut compressed = ZlibEncoder::new(Vec::new(), Compression::fast());
    let pixels = &raster[..frame.buffer_size()];
    match frame.color_type {
        png::ColorType::Rgb => compressed
            .write_all(pixels)
            .map_err(|error| error.to_string())?,
        png::ColorType::Rgba => {
            let mut rgb = vec![0; width as usize * 3];
            for row in pixels.chunks_exact(frame.line_size) {
                for (pixel, converted) in row
                    .as_chunks::<4>()
                    .0
                    .iter()
                    .zip(rgb.as_chunks_mut::<3>().0)
                {
                    let alpha = u16::from(pixel[3]);
                    for channel in 0..3 {
                        converted[channel] =
                            ((u16::from(pixel[channel]) * alpha + 255 * (255 - alpha) + 127) / 255)
                                as u8;
                    }
                }
                compressed
                    .write_all(&rgb)
                    .map_err(|error| error.to_string())?;
            }
        }
        _ => return Err("PDF 页面必须使用 RGB 颜色。".into()),
    }
    Ok((
        width,
        height,
        compressed.finish().map_err(|error| error.to_string())?,
    ))
}

#[cfg(test)]
mod tests {
    use super::*;
    use flate2::read::ZlibDecoder;
    use std::io::Read;

    fn image(height: u32) -> Vec<u8> {
        let mut bytes = Vec::new();
        let mut encoder = png::Encoder::new(&mut bytes, 70, height);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        let mut writer = encoder.write_header().unwrap();
        writer
            .write_image_data(&[0, 128, 252, 128].repeat(70 * height as usize))
            .unwrap();
        writer.finish().unwrap();
        bytes
    }

    #[test]
    fn builds_a4_pages_and_composites_transparency_on_white() {
        let png = image(99);
        let (_, _, rgb) = encode_image(&png).unwrap();
        let mut first_pixel = [0; 3];
        ZlibDecoder::new(rgb.as_slice())
            .read_exact(&mut first_pixel)
            .unwrap();
        assert_eq!(first_pixel, [127, 191, 253]);
        let mut page = (png.len() as u32).to_le_bytes().to_vec();
        page.extend(png);
        let pdf = build_pdf(&page.repeat(2)).unwrap();
        assert!(pdf.starts_with(b"%PDF-"));
        assert!(
            pdf.windows(b"/Count 2".len())
                .any(|chunk| chunk == b"/Count 2")
        );
    }

    #[test]
    #[ignore = "requires XIANPU_TEST_PDF_PACKET from the A5 browser regression"]
    fn browser_pages_survive_pdf_encoding() {
        let path = std::env::var_os("XIANPU_TEST_PDF_PACKET").unwrap();
        let packet = std::fs::read(path).unwrap();
        let pdf = build_pdf(&packet).unwrap();
        assert!(pdf.starts_with(b"%PDF-"));
        let mut remaining = packet.as_slice();
        let mut tail = pdf.as_slice();
        let mut count = 0;
        while !remaining.is_empty() {
            let (len, data) = remaining.split_first_chunk::<4>().unwrap();
            let (png, rest) = data.split_at(u32::from_le_bytes(*len) as usize);
            let (width, height, encoded) = encode_image(png).unwrap();
            assert_eq!((width, height), (2520, 3564));
            // Every verified RGB image must appear unmodified, in page order.
            let start = tail.windows(16).position(|w| w == &encoded[..16]).unwrap();
            assert!(tail[start..].starts_with(&encoded));
            tail = &tail[start + encoded.len()..];
            remaining = rest;
            count += 1;
        }
        assert!(count >= 2);
        let marker = format!("/Count {count}");
        assert!(pdf.windows(marker.len()).any(|w| w == marker.as_bytes()));
    }

    #[test]
    fn rejects_truncated_or_wrong_size_pages() {
        assert!(build_pdf(&[255, 0, 0, 0, 137]).is_err());
        assert!(encode_image(&image(98)).is_err());
    }
}
