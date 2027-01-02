mod backing;
mod commands;
mod lan_commands;
mod lan_discovery;
mod lan_nearby;
mod lan_nearby_commands;
mod lan_nearby_files;
mod lan_share;
mod library_location;
mod platform;
mod print_pdf;
mod share_gzip;
mod soundfont_slots;
mod tones;

use backing::BackingState;
#[allow(unused_imports)]
pub(crate) use commands::{
    ImportedScore, MAX_IMPORT_BYTES, check_dialog_path, decode_imported_score,
    store_import_with_seq, upload, validate_practice_pack_audio,
};
#[cfg(test)]
pub(crate) use commands::{activate, test_pcm_wav};
use std::{path::PathBuf, sync::Mutex};
use stringnote_library::Library;
use tauri::Manager;

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default();
    #[cfg(target_os = "windows")]
    let builder = platform::desktop_plugins(builder);
    #[cfg(target_os = "android")]
    let builder = platform::android_plugins(builder);
    let application = builder
        .manage(BackingState::default())
        .manage(tones::ToneStudioState::default())
        .manage(lan_commands::LanCommands::default())
        .manage(lan_nearby_commands::NearbyCommands::default())
        .manage(platform::file_open::OpenInbox::default())
        .setup(|app| {
            let override_path = std::env::var_os("XIANPU_TAURI_DATA_DIR").map(PathBuf::from);
            let config = app.path().app_config_dir()?;
            if !platform::configure_file_open(
                app.handle(),
                override_path.as_deref().unwrap_or(&config),
            )
            .map_err(std::io::Error::other)?
            {
                app.handle().exit(0);
                return Ok(());
            }
            #[cfg(target_os = "android")]
            let (library, location) =
                library_location::LibraryLocation::start_android(app.path().app_data_dir()?)
                    .map_err(std::io::Error::other)?;
            #[cfg(not(target_os = "android"))]
            let (library, location) = library_location::LibraryLocation::start(
                app.path().app_data_dir()?,
                override_path.clone(),
            )
            .map_err(std::io::Error::other)?;
            app.manage(soundfont_slots::SoundFontSlots::load(
                location.current_path(),
                location.is_read_only(),
            ));
            app.manage(tones::ToneStore::load(
                location.current_path(),
                location.is_read_only(),
            ));
            app.manage(location);
            app.manage(Mutex::new(library));
            app.manage(platform::tray::DesktopTray::load(
                override_path.as_deref().unwrap_or(&config).to_path_buf(),
            ));
            if let Err(error) = platform::setup(app.handle()) {
                eprintln!("系统托盘未启用：{error}");
            }
            Ok(())
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed)
                && let Some(studio) = window.try_state::<tones::ToneStudioState>()
            {
                if let Some(backing) = window.try_state::<BackingState>() {
                    studio.stop_and_release_session(&backing, None);
                } else {
                    studio.stop();
                }
            }
            if matches!(event, tauri::WindowEvent::Destroyed)
                && let Some(lan) = window.try_state::<lan_commands::LanCommands>()
            {
                lan.stop();
            }
            if matches!(event, tauri::WindowEvent::Destroyed)
                && let Some(nearby) = window.try_state::<lan_nearby_commands::NearbyCommands>()
            {
                nearby.stop();
            }
            platform::on_window_event(window, event);
        })
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .invoke_handler(tauri::generate_handler![
            platform::platform_capabilities,
            platform::android_pause_for_background,
            platform::android_attach_bridge,
            platform::android_incoming,
            platform::android_import_incoming,
            platform::android_share_pack,
            platform::android_microphone,
            platform::android_local_network,
            platform::android_lan_multicast,
            platform::android_scan_lan_code,
            platform::android_scan_share_code,
            platform::android_local_network_status,
            lan_nearby_commands::nearby_start,
            lan_nearby_commands::nearby_rename,
            lan_nearby_commands::nearby_stop,
            lan_nearby_commands::nearby_status,
            lan_nearby_commands::nearby_list,
            lan_nearby_commands::nearby_connect,
            lan_nearby_commands::nearby_send_items,
            lan_nearby_commands::nearby_send,
            lan_nearby_commands::nearby_verify,
            lan_nearby_commands::nearby_decide,
            lan_nearby_commands::nearby_decide_batch,
            lan_nearby_commands::nearby_abort_item,
            lan_nearby_commands::nearby_disconnect,
            lan_nearby_commands::nearby_cancel,
            lan_commands::lan_interfaces,
            lan_commands::lan_start,
            lan_commands::lan_poll,
            lan_commands::lan_stop,
            lan_commands::lan_discover,
            lan_commands::lan_send,
            lan_commands::lan_decide,
            platform::android_read_clipboard,
            platform::android_audio_focus,
            platform::android_update_manifest,
            platform::open_android_update,
            platform::android_set_system_bars,
            commands::score::import_score,
            platform::file_open::pending_platform_open,
            platform::file_open::dismiss_platform_open,
            commands::score::import_platform_open,
            commands::migration_share::decode_share_v1,
            commands::migration_share::decode_share_v2,
            share_gzip::compress_share_gzip,
            share_gzip::decompress_share_gzip,
            commands::score::append_ai_score,
            commands::score::ai_arrangement_source,
            commands::theory::theory_chord_shapes,
            commands::theory::score_chord_voicings,
            backing::audition::audition_score_chord,
            backing::audition::audition_theory_notes,
            backing::audition::stop_theory_audition,
            backing::audition::render_soundfont_notes,
            soundfont_slots::studio_tone_status,
            soundfont_slots::set_studio_tone,
            soundfont_slots::soundfont_sources,
            soundfont_slots::import_soundfont,
            soundfont_slots::import_soundfont_upload,
            soundfont_slots::reset_soundfont,
            tones::commands::tone_catalog,
            tones::commands::tone_save_preset,
            tones::commands::tone_delete_preset,
            tones::commands::tone_toggle_favorite,
            tones::commands::tone_set_category_default,
            tones::commands::tone_inspect_sf2_path,
            tones::commands::tone_inspect_sf2_asset,
            tones::commands::tone_import_sf2_path,
            tones::commands::tone_import_sf2_upload,
            tones::commands::tone_import_ir_path,
            tones::commands::tone_import_ir_upload,
            tones::commands::tone_import_nam_path,
            tones::commands::tone_import_nam_upload,
            tones::commands::tone_delete_asset,
            tones::commands::tone_export_recipe,
            tones::commands::tone_import_recipe_text,
            tones::commands::tone_export_pack_path,
            tones::commands::tone_export_pack_bytes,
            tones::commands::tone_import_pack_path,
            tones::commands::tone_import_pack_upload,
            tones::commands::tone_studio_start,
            tones::commands::tone_studio_update_dsp,
            tones::commands::tone_studio_update_stage1,
            tones::commands::tone_studio_set_ab,
            tones::commands::tone_studio_set_paused,
            tones::commands::tone_studio_stop,
            backing::audition::audition_score_progression,
            backing::audition::set_score_audition_volume,
            commands::score::set_score_chord_presentation,
            commands::theory::theory_identify_chord,
            commands::score::create_score,
            commands::score::edit_score_details,
            commands::score::edit_score_header,
            commands::score::set_score_column_mode,
            commands::score::duplicate_library_score,
            commands::score::delete_library_score,
            commands::score::import_lyrics,
            commands::backing_bind::attach_backing,
            commands::backing_bind::detach_backing,
            commands::backing_bind::bind_deck_track,
            commands::backing_bind::save_practice_settings,
            commands::score::move_chord,
            commands::score::edit_chord,
            commands::score::add_score_palette_chord,
            commands::score::remove_score_palette_chord,
            commands::score::optimize_score_voicings,
            commands::score::edit_lyric,
            commands::score::edit_lyric_structure,
            commands::score::preview_lyric_structure,
            commands::score::align_stacked_lyrics,
            commands::score::edit_tab,
            backing::tab_preview::begin_tab_preview,
            commands::score::prewarm_tab_preview,
            commands::score::start_tab_preview,
            commands::score::tab_midi_steps,
            commands::score::lyric_midi_pitches,
            backing::tab_preview::stop_tab_preview,
            backing::tab_preview::set_tab_preview_paused,
            backing::tab_preview::seek_tab_preview,
            backing::tab_preview::tab_preview_status,
            backing::tab_preview::update_tab_editor_loop,
            platform::pending_windows_exit,
            platform::finish_windows_exit,
            platform::tray_menu_state,
            platform::tray_menu_action,
            platform::tray::desktop_tray_status,
            platform::set_practice_fullscreen,
            platform::open_external_url,
            platform::tray::set_close_to_tray,
            backing::metronome::metronome_status,
            backing::metronome::release_score_metronome,
            backing::metronome::start_metronome,
            backing::metronome::stop_metronome,
            backing::metronome::set_metronome_volume,
            commands::score::transpose_score,
            commands::score::apply_capo_recommendation,
            commands::score::move_score_history,
            commands::score::export_score,
            commands::score::export_practice_pack,
            commands::library::search_library,
            commands::library::library_song_navigation,
            commands::library::list_library_categories,
            commands::library::create_library_category,
            commands::library::change_library_category,
            commands::score::set_score_favorite,
            commands::library::open_library_score,
            commands::library::peek_library_score_meta,
            commands::library::rehearsal_song_titles,
            commands::library::peek_library_scores,
            commands::migration_share::import_legacy_library,
            commands::migration_share::import_legacy_backing,
            commands::migration_share::detect_legacy_wpf_library,
            commands::migration_share::migrate_legacy_wpf_directory,
            commands::migration_share::read_legacy_theory_notes,
            commands::migration_share::read_legacy_drill_log,
            commands::theory::add_real_song_track,
            commands::theory::list_real_song_tracks,
            commands::theory::read_real_song_audio,
            commands::theory::store_real_song_settings,
            commands::theory::remove_real_song_track,
            commands::theory::load_drill_progress,
            commands::theory::merge_drill_progress,
            commands::theory::load_theory_notebook,
            commands::theory::save_theory_notebook,
            commands::theory::merge_theory_notebook,
            commands::theory::list_library_custom_chords,
            commands::theory::save_library_custom_chord,
            commands::theory::save_library_fingering_suggestion,
            commands::theory::remove_library_custom_chord,
            library_location::library_location,
            library_location::schedule_library_directory,
            library_location::open_library_directory,
            library_location::library_storage_stats,
            commands::library::preview_media_cleanup,
            commands::library::cleanup_unused_media,
            commands::library::list_library_snapshots,
            commands::library::create_library_snapshot,
            commands::library::restore_library_snapshot,
            commands::library::export_library_backup,
            commands::library::restore_library_backup,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            commands::library::export_library_backup_to_path,
            #[cfg(not(any(target_os = "android", target_os = "ios")))]
            commands::library::restore_library_backup_from_path,
            print_pdf::render_pdf,
            backing::coordinator::active_playback_score,
            backing::backing_track::begin_backing,
            backing::backing_track::start_backing,
            backing::coordinator::warmup_audio_output,
            backing::backing_track::set_backing_volume,
            backing::backing_track::set_backing_click_gain,
            backing::backing_track::pause_backing,
            backing::backing_track::stop_backing,
            backing::backing_track::seek_backing,
            backing::backing_track::backing_duration,
            backing::guide_cache::preview_backing_guide,
            backing::backing_track::backing_position
        ])
        .build(tauri::generate_context!())
        .expect("could not start StringNote");
    application.run(platform::on_run_event);
}
