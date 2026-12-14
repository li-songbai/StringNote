use std::{env, fs::File, io::Write};
use stringnote_score::PracticePack;

fn main() -> Result<(), Box<dyn std::error::Error>> {
    let mut args = env::args_os().skip(1);
    let (Some(pack_path), Some(score_path), None) = (args.next(), args.next(), args.next()) else {
        return Err("Usage: stringnote-pack <input.xianpu.zip> <output.xianpu.json>".into());
    };
    let pack = PracticePack::read(File::open(pack_path)?)?;
    let json = serde_json::to_vec_pretty(&pack.score)?;
    File::create_new(score_path)?.write_all(&json)?;
    Ok(())
}
