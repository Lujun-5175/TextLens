//! Local Ask-conversation history.
//!
//! Each conversation lives in its own directory next to `settings.json`:
//! `ask-conversations/<id>/conversation.json` plus `images/`. Text is stored
//! as-is; attachment pixels are the already-compressed JPEG/PNG/WebP bytes the
//! renderer sent, so restoring a conversation can feed the same images back to
//! the model. The user explicitly chose this over the earlier text-only
//! history; delete/clear remove the directory and its pixels.
//!
//! Invariants:
//! - A corrupt record is skipped, never deleted.
//! - Saves are atomic per conversation; a failed write leaves the old record.
//! - The store is capped by conversation count and total image bytes; the
//!   oldest conversations are evicted first, never the one being written.

use std::{
    collections::HashSet,
    fs,
    path::{Path, PathBuf},
};

use base64::{engine::general_purpose::STANDARD, Engine as _};
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};

use crate::actions::ChatImage;
use crate::openai_protocol::TokenUsage;

pub(crate) const ASK_HISTORY_DIR: &str = "ask-conversations";
/// Evicted conversations are moved here instead of being deleted; the visible
/// list still contains only the newest few. Explicit delete/clear also remove
/// the archived copies so a privacy delete stays a delete.
pub(crate) const ASK_ARCHIVE_DIR: &str = "ask-conversations-archive";
pub(crate) const ASK_HISTORY_LIMIT: usize = 3;
/// The archive exists to soften eviction, not to grow forever. Keep the newest
/// entries within both a count and a byte budget; per-entry delete is exposed
/// in the history popover.
const ASK_ARCHIVE_LIMIT: usize = 20;
const MAX_ARCHIVE_IMAGE_BYTES: u64 = 512 * 1024 * 1024;
const RECORD_FILE: &str = "conversation.json";
const IMAGES_DIR: &str = "images";
const MAX_TITLE_CHARS: usize = 80;
// The live limits are character-based (200k conversation context, 50k prompt,
// 20k selection), so Chinese text at 3 bytes/char outgrew the old 64 KiB caps
// well before the app needed to truncate. Keep byte caps as a storage safety
// net, but size them above the live limits.
const MAX_TURN_TEXT_BYTES: usize = 1024 * 1024;
const MAX_ASK_SYSTEM_BYTES: usize = 512 * 1024;
const MAX_SOURCE_TEXT_BYTES: usize = 256 * 1024;
const MAX_TURNS: usize = 80;
const MAX_IMAGES_PER_TURN: usize = 4;
const MAX_IMAGE_BASE64_BYTES: usize = 5 * 1024 * 1024;
const MAX_CONVERSATION_IMAGE_BYTES: u64 = 24 * 1024 * 1024;
const MAX_STORE_IMAGE_BYTES: u64 = 256 * 1024 * 1024;

static ASK_HISTORY_LOCK: Mutex<()> = Mutex::new(());

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AskImageRef {
    pub name: String,
    pub media_type: String,
    /// File name inside the conversation's `images/` directory.
    pub file: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct StoredAskTurn {
    /// `user` or `assistant`.
    pub role: String,
    pub content: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub images: Vec<AskImageRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AskConversation {
    pub id: String,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
    pub provider_id: String,
    pub model_id: String,
    pub action_id: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub ask_system: String,
    #[serde(default, skip_serializing_if = "String::is_empty")]
    pub source_text: String,
    /// Provider usage of the last completed request, kept so a restored
    /// conversation can show the real context size instead of re-estimating.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub usage: Option<TokenUsage>,
    /// A user title. Empty/missing falls back to the generated `title`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub custom_title: Option<String>,
    #[serde(default, skip_serializing_if = "is_false")]
    pub pinned: bool,
    pub turns: Vec<StoredAskTurn>,
}

fn is_false(value: &bool) -> bool {
    !*value
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct AskConversationSummary {
    pub id: String,
    pub title: String,
    pub created_at: String,
    pub updated_at: String,
    pub provider_id: String,
    pub model_id: String,
    pub turn_count: usize,
    pub has_images: bool,
    pub pinned: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub(crate) struct RestoredAskTurn {
    pub role: String,
    pub content: String,
    pub images: Vec<ChatImage>,
}

pub(crate) fn store_root(config_dir: &Path) -> PathBuf {
    config_dir.join(ASK_HISTORY_DIR)
}

pub(crate) fn archive_root(config_dir: &Path) -> PathBuf {
    config_dir.join(ASK_ARCHIVE_DIR)
}

/// The archive sits beside the live store, so trimming is a fast same-volume
/// rename instead of a copy.
fn archive_root_for_store(root: &Path) -> PathBuf {
    root.parent()
        .map(|parent| parent.join(ASK_ARCHIVE_DIR))
        .unwrap_or_else(|| root.join(ASK_ARCHIVE_DIR))
}

fn archive_conversation(root: &Path, id: &str, source: &Path) -> Result<(), String> {
    let archive = archive_root_for_store(root);
    fs::create_dir_all(&archive).map_err(|error| format!("无法创建对话归档目录：{error}"))?;
    let destination = archive.join(id);
    if destination.exists() {
        // Same id can be re-saved after an earlier eviction; keep the newest
        // copy only.
        fs::remove_dir_all(&destination).map_err(|error| format!("无法替换归档对话：{error}"))?;
    }
    fs::rename(source, &destination).map_err(|error| format!("无法归档对话：{error}"))
}

/// Moves one archived conversation back into the live store and refreshes its
/// timestamp, so the restored record is the newest and the next trim does not
/// immediately evict it again. The caller can then load it normally.
pub(crate) fn restore_archived(root: &Path, id: &str) -> Result<(), String> {
    let _guard = ASK_HISTORY_LOCK.lock();
    let id = validated_id(id).ok_or_else(|| "对话标识无效".to_owned())?;
    let source = archive_root_for_store(root).join(&id);
    if !source.is_dir() {
        return Err("归档对话不存在".to_owned());
    }
    fs::create_dir_all(root).map_err(|error| format!("无法创建历史目录：{error}"))?;
    let destination = root.join(&id);
    if destination.exists() {
        return Err("该对话已在历史中".to_owned());
    }
    fs::rename(&source, &destination).map_err(|error| format!("无法恢复归档对话：{error}"))?;
    if let Some(mut record) = read_record(&destination) {
        record.updated_at = crate::request_log::now_iso8601();
        write_record(&destination, &record)?;
    }
    trim_store(root, &id);
    Ok(())
}

/// Renames one live conversation. An empty title clears the override and lets
/// the generated first-question title return.
pub(crate) fn rename(root: &Path, id: &str, title: &str) -> Result<AskConversationSummary, String> {
    let _guard = ASK_HISTORY_LOCK.lock();
    let id = validated_id(id).ok_or_else(|| "对话标识无效".to_owned())?;
    let title = title.trim();
    if title.chars().count() > MAX_TITLE_CHARS {
        return Err(format!("标题最多包含 {MAX_TITLE_CHARS} 个字符"));
    }
    let directory = root.join(&id);
    let Some(mut record) = read_record(&directory) else {
        return Err("对话不存在或已损坏".to_owned());
    };
    record.custom_title = (!title.is_empty()).then(|| title.to_owned());
    write_record(&directory, &record)?;
    Ok(summary_for(&record))
}

/// Pins or unpins one live conversation. Pinned records never take part in
/// eviction; unpinning refreshes `updated_at` so the record does not fall out
/// of the live list immediately.
pub(crate) fn set_pinned(
    root: &Path,
    id: &str,
    pinned: bool,
) -> Result<AskConversationSummary, String> {
    let _guard = ASK_HISTORY_LOCK.lock();
    let id = validated_id(id).ok_or_else(|| "对话标识无效".to_owned())?;
    let directory = root.join(&id);
    let Some(mut record) = read_record(&directory) else {
        return Err("对话不存在或已损坏".to_owned());
    };
    record.pinned = pinned;
    record.updated_at = crate::request_log::now_iso8601();
    write_record(&directory, &record)?;
    trim_store(root, &id);
    Ok(summary_for(&record))
}

/// Saves one conversation, writing any new attachment bytes beside it. Returns
/// `Ok(())` for a conversation with no turns (nothing worth listing).
pub(crate) fn save(
    root: &Path,
    mut record: AskConversation,
    turn_images: &[Vec<ChatImage>],
) -> Result<(), String> {
    let _guard = ASK_HISTORY_LOCK.lock();
    let id = validated_id(&record.id).ok_or_else(|| "对话标识无效".to_owned())?;
    let directory = root.join(&id);
    let images_dir = directory.join(IMAGES_DIR);

    if record.turns.is_empty() {
        return Ok(());
    }

    // Preserve the first-seen creation time; every save refreshes updated_at.
    let existing = read_record(&directory);
    if let Some(existing) = &existing {
        record.created_at = existing.created_at.clone();
        // A streaming/teardown save may not have usage yet; keep the last
        // exact provider count instead of erasing it.
        if record.usage.is_none() {
            record.usage = existing.usage.clone();
        }
        // Pin/rename are metadata edits; a conversation save must not clear
        // them just because the runtime built a fresh record.
        record.pinned = existing.pinned;
        if record.custom_title.is_none() {
            record.custom_title = existing.custom_title.clone();
        }
    }
    if record.created_at.is_empty() {
        record.created_at = crate::request_log::now_iso8601();
    }
    record.updated_at = crate::request_log::now_iso8601();
    record.title = title_for(&record);
    record.ask_system = truncate_utf8(&record.ask_system, MAX_ASK_SYSTEM_BYTES);
    record.source_text = truncate_utf8(&record.source_text, MAX_SOURCE_TEXT_BYTES);
    let mut dropped_turns = 0usize;
    if record.turns.len() > MAX_TURNS {
        // Keep the most recent turns; the live continue limit is smaller.
        // Attachment payloads are indexed by the turn's position in the
        // request thread, so remember the cut and offset the lookup below.
        dropped_turns = record.turns.len() - MAX_TURNS;
        record.turns.drain(..dropped_turns);
    }
    for turn in &mut record.turns {
        turn.content = truncate_utf8(&turn.content, MAX_TURN_TEXT_BYTES);
    }

    fs::create_dir_all(&images_dir).map_err(|error| format!("无法创建对话目录：{error}"))?;

    // Images are all-or-nothing per conversation: a half-restored conversation
    // would silently disagree with what the model saw. Decoding names each
    // payload by its content, so an unchanged image keeps the same file and a
    // save never overwrites a file the committed record still references.
    let mut decoded = Vec::with_capacity(record.turns.len());
    let mut total_image_bytes = 0u64;
    let mut images_ok = true;
    for (turn_index, turn) in record.turns.iter().enumerate() {
        let mut turn_decoded = Vec::new();
        if turn.role == "user" {
            let provided = turn_images
                .get(turn_index + dropped_turns)
                .cloned()
                .unwrap_or_default();
            for image in provided.iter().take(MAX_IMAGES_PER_TURN) {
                if image.data.len() > MAX_IMAGE_BASE64_BYTES {
                    images_ok = false;
                    break;
                }
                let Some(bytes) = STANDARD
                    .decode(&image.data)
                    .ok()
                    .filter(|bytes| !bytes.is_empty())
                else {
                    images_ok = false;
                    break;
                };
                let Some(extension) = image_extension(&image.media_type) else {
                    images_ok = false;
                    break;
                };
                total_image_bytes += bytes.len() as u64;
                turn_decoded.push((
                    image.name.clone(),
                    image.media_type.clone(),
                    format!("image-{:016x}.{extension}", image_digest(&bytes)),
                    bytes,
                ));
            }
        }
        if !images_ok || total_image_bytes > MAX_CONVERSATION_IMAGE_BYTES {
            images_ok = false;
            break;
        }
        decoded.push(turn_decoded);
    }
    if !images_ok {
        eprintln!("[ask-history] stage=images error=conversation-cap; saving text only");
        for turn in &mut record.turns {
            turn.images.clear();
        }
    } else {
        for (turn_index, turn_decoded) in decoded.iter().enumerate() {
            let mut refs = Vec::new();
            for (name, media_type, file, bytes) in turn_decoded {
                match write_image(&images_dir, file, bytes) {
                    Ok(()) => refs.push(AskImageRef {
                        name: name.clone(),
                        media_type: media_type.clone(),
                        file: file.clone(),
                    }),
                    Err(error) => {
                        eprintln!(
                            "[ask-history] stage=image-write turn={turn_index} error={error}"
                        );
                        images_ok = false;
                    }
                }
            }
            record.turns[turn_index].images = refs;
        }
        if !images_ok {
            // A partial image set cannot be restored honestly; keep none.
            eprintln!("[ask-history] stage=images error=write; saving text only");
            for turn in &mut record.turns {
                turn.images.clear();
            }
        }
    }

    if let Err(error) = write_record(&directory, &record) {
        // The old record is still committed. Remove only files it does not
        // reference, so a failed save cannot destroy the previous pixels.
        let committed = existing.as_ref().map(referenced_images).unwrap_or_default();
        gc_unreferenced_images(&directory, &committed);
        return Err(error);
    }
    // The new record is committed; anything older is now unreachable.
    gc_unreferenced_images(&directory, &referenced_images(&record));
    trim_store(root, &id);
    Ok(())
}

/// Lists conversations newest-first. Corrupt records are skipped.
pub(crate) fn list(root: &Path) -> Vec<AskConversationSummary> {
    let mut summaries = Vec::new();
    let Ok(entries) = fs::read_dir(root) else {
        return summaries;
    };
    for entry in entries.flatten() {
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let Some(record) = read_record(&entry.path()) else {
            continue;
        };
        summaries.push(summary_for(&record));
    }
    summaries.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
    // Pinned conversations are always listed; the cap applies only to the
    // unpinned tail so pinning cannot silently push a conversation out.
    let mut pinned: Vec<AskConversationSummary> = summaries
        .iter()
        .filter(|summary| summary.pinned)
        .cloned()
        .collect();
    let unpinned: Vec<AskConversationSummary> = summaries
        .into_iter()
        .filter(|summary| !summary.pinned)
        .take(ASK_HISTORY_LIMIT)
        .collect();
    pinned.extend(unpinned);
    pinned
}

/// Lists every archived conversation newest-first. The archive is already
/// capped by `trim_archive`, so no extra truncation here.
pub(crate) fn list_archive(root: &Path) -> Vec<AskConversationSummary> {
    let mut summaries = Vec::new();
    let Ok(entries) = fs::read_dir(archive_root_for_store(root)) else {
        return summaries;
    };
    for entry in entries.flatten() {
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let Some(record) = read_record(&entry.path()) else {
            continue;
        };
        summaries.push(summary_for(&record));
    }
    summaries.sort_by(|left, right| right.updated_at.cmp(&left.updated_at));
    summaries
}

fn summary_for(record: &AskConversation) -> AskConversationSummary {
    AskConversationSummary {
        id: record.id.clone(),
        title: record
            .custom_title
            .clone()
            .filter(|title| !title.trim().is_empty())
            .unwrap_or_else(|| record.title.clone()),
        created_at: record.created_at.clone(),
        updated_at: record.updated_at.clone(),
        provider_id: record.provider_id.clone(),
        model_id: record.model_id.clone(),
        turn_count: record.turns.len(),
        has_images: record.turns.iter().any(|turn| !turn.images.is_empty()),
        pinned: record.pinned,
    }
}

pub(crate) fn load_one(root: &Path, id: &str) -> Option<AskConversation> {
    let id = validated_id(id)?;
    read_record(&root.join(id))
}

/// Loads a record plus the attachment bytes needed to seed a native session.
/// Missing or unreadable image files are skipped; the text still restores.
pub(crate) fn load_for_restore(
    root: &Path,
    id: &str,
) -> Option<(AskConversation, Vec<RestoredAskTurn>)> {
    let record = load_one(root, id)?;
    let images_dir = root.join(validated_id(&record.id)?).join(IMAGES_DIR);
    let mut total_bytes = 0u64;
    let mut turns = Vec::with_capacity(record.turns.len());
    for turn in &record.turns {
        if turn.role != "user" && turn.role != "assistant" {
            continue;
        }
        let mut images = Vec::new();
        if turn.role == "user" {
            for image in turn.images.iter().take(MAX_IMAGES_PER_TURN) {
                if !safe_file_name(&image.file) {
                    continue;
                }
                let Some(extension) = image_extension(&image.media_type) else {
                    continue;
                };
                if !image.file.ends_with(extension) {
                    continue;
                }
                let Ok(bytes) = fs::read(images_dir.join(&image.file)) else {
                    continue;
                };
                if bytes.is_empty() {
                    continue;
                }
                total_bytes += bytes.len() as u64;
                if total_bytes > MAX_CONVERSATION_IMAGE_BYTES {
                    break;
                }
                images.push(ChatImage {
                    name: image.name.clone(),
                    media_type: image.media_type.clone(),
                    data: STANDARD.encode(bytes),
                });
            }
        }
        turns.push(RestoredAskTurn {
            role: turn.role.clone(),
            content: turn.content.clone(),
            images,
        });
    }
    Some((record, turns))
}

/// Exports one conversation as Markdown plus its image files.
pub(crate) fn export_conversation(
    root: &Path,
    id: &str,
    destination: &Path,
) -> Result<PathBuf, String> {
    let record = load_one(root, id).ok_or_else(|| "对话不存在或已损坏".to_owned())?;
    export_record(root, &record, destination)
}

/// Exports every valid conversation, live and archived, one folder each, and
/// writes an index. "Export all" is the backup path before "clear", so it must
/// include the archive that clear will also delete.
pub(crate) fn export_all(root: &Path, destination: &Path) -> Result<(PathBuf, usize), String> {
    fs::create_dir_all(destination).map_err(|error| format!("无法创建导出目录：{error}"))?;
    let archive = archive_root_for_store(root);
    let mut records: Vec<(PathBuf, AskConversation)> = Vec::new();
    for source in [root, archive.as_path()] {
        let Ok(entries) = fs::read_dir(source) else {
            continue;
        };
        for entry in entries.flatten() {
            if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
                continue;
            }
            if let Some(record) = read_record(&entry.path()) {
                records.push((source.to_path_buf(), record));
            }
        }
    }
    records.sort_by(|left, right| right.1.updated_at.cmp(&left.1.updated_at));

    let mut index = String::from("# Ask 对话导出\n\n");
    let mut exported = 0usize;
    for (source, record) in &records {
        let folder = unique_export_folder(destination, record);
        export_record(source, record, &destination.join(&folder))?;
        index.push_str(&format!(
            "- [{}](<{}/conversation.md>) — {}\n",
            markdown_alt(&markdown_title(&record.title)),
            folder,
            record.updated_at
        ));
        exported += 1;
    }
    fs::write(destination.join("index.md"), index)
        .map_err(|error| format!("无法写入导出索引：{error}"))?;
    Ok((destination.to_path_buf(), exported))
}

/// A timestamped, collision-free export directory under `base`.
pub(crate) fn unique_export_root(base: &Path) -> Result<PathBuf, String> {
    fs::create_dir_all(base).map_err(|error| format!("无法创建导出目录：{error}"))?;
    let stamp = crate::request_log::now_iso8601()
        .replace(':', "-")
        .trim_end_matches('Z')
        .to_owned();
    let first = base.join(&stamp);
    if !first.exists() {
        return Ok(first);
    }
    for suffix in 2..1000 {
        let candidate = base.join(format!("{stamp}-{suffix}"));
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err("无法创建唯一的导出目录".to_owned())
}

fn export_record(
    root: &Path,
    record: &AskConversation,
    destination: &Path,
) -> Result<PathBuf, String> {
    let id = validated_id(&record.id).ok_or_else(|| "对话标识无效".to_owned())?;
    let images_in = root.join(id).join(IMAGES_DIR);
    let images_out = destination.join(IMAGES_DIR);
    fs::create_dir_all(&images_out).map_err(|error| format!("无法创建导出目录：{error}"))?;

    let mut markdown = String::new();
    markdown.push_str(&format!("# {}\n\n", markdown_title(&record.title)));
    markdown.push_str(&format!(
        "- 对话时间：{} → {}\n- 模型：{} / {}\n",
        record.created_at, record.updated_at, record.provider_id, record.model_id
    ));
    if !record.source_text.trim().is_empty() {
        markdown.push_str("\n## 来源文本\n\n");
        markdown.push_str(record.source_text.trim());
        markdown.push('\n');
    }
    markdown.push_str("\n---\n");
    for turn in &record.turns {
        let who = if turn.role == "user" { "你" } else { "AI" };
        markdown.push_str(&format!("\n## {who}\n\n{}\n", turn.content.trim_end()));
        for image in &turn.images {
            let copied = safe_file_name(&image.file)
                && image_extension(&image.media_type)
                    .is_some_and(|extension| image.file.ends_with(extension))
                && images_in.join(&image.file).is_file()
                && fs::copy(images_in.join(&image.file), images_out.join(&image.file)).is_ok();
            if copied {
                markdown.push_str(&format!(
                    "\n![{}](images/{})\n",
                    markdown_alt(&image.name),
                    image.file
                ));
            } else {
                markdown.push_str(&format!("\n图片：{}\n", image.name));
            }
        }
    }
    fs::write(destination.join("conversation.md"), markdown)
        .map_err(|error| format!("无法写入对话导出：{error}"))?;
    Ok(destination.to_path_buf())
}

fn markdown_title(title: &str) -> String {
    let title = title.replace(['\r', '\n'], " ").trim().to_owned();
    if title.is_empty() {
        "问 AI 对话".to_owned()
    } else {
        title
    }
}

fn markdown_alt(text: &str) -> String {
    text.replace(['[', ']', '\r', '\n'], " ")
}

fn unique_export_folder(destination: &Path, record: &AskConversation) -> String {
    let mut base = markdown_title(&record.title);
    for invalid in ['<', '>', ':', '"', '/', '\\', '|', '?', '*'] {
        base = base.replace(invalid, "-");
    }
    let base: String = base.chars().take(40).collect();
    let base = base.trim().trim_matches('.').to_owned();
    let base = if base.is_empty() {
        "对话".to_owned()
    } else {
        base
    };
    let short = record.id.chars().take(8).collect::<String>();
    let stem = format!("{base}-{short}");
    if !destination.join(&stem).exists() {
        return stem;
    }
    for suffix in 2..100 {
        let candidate = format!("{stem}-{suffix}");
        if !destination.join(&candidate).exists() {
            return candidate;
        }
    }
    format!("{stem}-{}", record.id)
}

pub(crate) fn delete(root: &Path, id: &str) -> Result<bool, String> {
    let _guard = ASK_HISTORY_LOCK.lock();
    let Some(id) = validated_id(id) else {
        return Ok(false);
    };
    let directory = root.join(id);
    let existed = directory.exists();
    if existed {
        fs::remove_dir_all(&directory).map_err(|error| format!("无法删除对话：{error}"))?;
    }
    // A privacy delete must also remove an older archived copy with this id.
    let archived = archive_root_for_store(root).join(id);
    if archived.exists() {
        fs::remove_dir_all(&archived).map_err(|error| format!("无法删除归档对话：{error}"))?;
    }
    Ok(existed)
}

/// Deletes one archived copy without touching a live record with the same id.
pub(crate) fn delete_archived(root: &Path, id: &str) -> Result<bool, String> {
    let _guard = ASK_HISTORY_LOCK.lock();
    let Some(id) = validated_id(id) else {
        return Ok(false);
    };
    let directory = archive_root_for_store(root).join(id);
    let existed = directory.exists();
    if existed {
        fs::remove_dir_all(&directory).map_err(|error| format!("无法删除归档对话：{error}"))?;
    }
    Ok(existed)
}

pub(crate) fn clear(root: &Path) -> Result<(), String> {
    let _guard = ASK_HISTORY_LOCK.lock();
    if root.exists() {
        fs::remove_dir_all(root).map_err(|error| format!("无法清空对话历史：{error}"))?;
    }
    let archive = archive_root_for_store(root);
    if archive.exists() {
        fs::remove_dir_all(&archive).map_err(|error| format!("无法清空对话归档：{error}"))?;
    }
    Ok(())
}

fn read_record(directory: &Path) -> Option<AskConversation> {
    let bytes = fs::read(directory.join(RECORD_FILE)).ok()?;
    let record: AskConversation = serde_json::from_slice(&bytes).ok()?;
    validated_id(&record.id)?;
    Some(record)
}

fn write_record(directory: &Path, record: &AskConversation) -> Result<(), String> {
    fs::create_dir_all(directory).map_err(|error| format!("无法创建对话目录：{error}"))?;
    let destination = directory.join(RECORD_FILE);
    let temporary = directory.join(format!("{RECORD_FILE}.next"));
    let bytes =
        serde_json::to_vec_pretty(record).map_err(|error| format!("无法编码对话记录：{error}"))?;
    fs::write(&temporary, bytes).map_err(|error| format!("无法写入对话记录：{error}"))?;
    crate::settings::atomic_file::replace_file(&temporary, &destination)
        .map_err(|error| format!("无法提交对话记录：{error}"))
}

/// Content-addressed image names let an unchanged screenshot keep its file
/// across saves; a changed one lands under a new name, so the committed record
/// never points at bytes that were overwritten in place.
fn image_digest(bytes: &[u8]) -> u64 {
    // FNV-1a: deterministic, no dependency, and plenty for collision avoidance
    // among the few dozen screenshots a conversation can hold.
    let mut hash = 0xcbf2_9ce4_8422_2325u64;
    for byte in bytes {
        hash ^= u64::from(*byte);
        hash = hash.wrapping_mul(0x0000_0100_0000_01b3);
    }
    hash
}

/// Writes one payload without ever replacing existing bytes. A crash or a
/// failed rename leaves at most a `.tmp` file, which the post-commit GC drops.
fn write_image(directory: &Path, file: &str, bytes: &[u8]) -> std::io::Result<()> {
    let destination = directory.join(file);
    if destination.is_file() {
        return Ok(());
    }
    let temporary = directory.join(format!("{file}.tmp"));
    fs::write(&temporary, bytes)?;
    if let Err(error) = fs::rename(&temporary, &destination) {
        let _ = fs::remove_file(&temporary);
        if destination.is_file() {
            return Ok(());
        }
        return Err(error);
    }
    Ok(())
}

fn referenced_images(record: &AskConversation) -> HashSet<String> {
    record
        .turns
        .iter()
        .flat_map(|turn| turn.images.iter())
        .filter(|image| safe_file_name(&image.file))
        .map(|image| image.file.clone())
        .collect()
}

/// Drops every file in `images/` the given record does not reference. This is
/// what removes images from earlier generations and abandoned `.tmp` writes;
/// it must only run against a record that is actually committed (or the old
/// record after a failed commit).
fn gc_unreferenced_images(directory: &Path, referenced: &HashSet<String>) {
    let Ok(entries) = fs::read_dir(directory.join(IMAGES_DIR)) else {
        return;
    };
    for entry in entries.flatten() {
        if !entry.file_type().is_ok_and(|kind| kind.is_file()) {
            continue;
        }
        let name = entry.file_name();
        let Some(name) = name.to_str() else {
            continue;
        };
        if !referenced.contains(name) {
            let _ = fs::remove_file(entry.path());
        }
    }
}

fn trim_store(root: &Path, keep_id: &str) {
    let Ok(entries) = fs::read_dir(root) else {
        return;
    };
    let mut conversations: Vec<(String, String, PathBuf, u64, bool)> = Vec::new();
    for entry in entries.flatten() {
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let Some(record) = read_record(&entry.path()) else {
            continue;
        };
        let image_bytes = directory_image_bytes(&entry.path());
        conversations.push((
            record.id,
            record.updated_at,
            entry.path(),
            image_bytes,
            record.pinned,
        ));
    }
    conversations.sort_by(|left, right| left.1.cmp(&right.1));

    let mut total_images: u64 = conversations.iter().map(|entry| entry.3).sum();
    let mut unpinned_count = conversations.iter().filter(|entry| !entry.4).count();
    for (id, _, path, image_bytes, pinned) in &conversations {
        // Pinning is the user's explicit "keep this" signal; the cap and the
        // image budget only apply to the unpinned tail.
        if *pinned || id == keep_id {
            continue;
        }
        if unpinned_count <= ASK_HISTORY_LIMIT && total_images <= MAX_STORE_IMAGE_BYTES {
            break;
        }
        // Never destroy an evicted conversation: move it to the sibling
        // archive. A failed move leaves it in the live store, which is safer
        // than silently losing it.
        if archive_conversation(root, id, path).is_ok() {
            unpinned_count -= 1;
            total_images = total_images.saturating_sub(*image_bytes);
        }
    }
    trim_archive(root);
}

/// Keeps the archive bounded. Newest entries survive; once either the count or
/// the image budget is exceeded, every older directory is removed. That is a
/// deliberate second cap on data the user asked to keep only recently.
fn trim_archive(root: &Path) {
    let archive = archive_root_for_store(root);
    let Ok(entries) = fs::read_dir(&archive) else {
        return;
    };
    let mut conversations: Vec<(PathBuf, String, u64)> = Vec::new();
    for entry in entries.flatten() {
        if !entry.file_type().is_ok_and(|kind| kind.is_dir()) {
            continue;
        }
        let path = entry.path();
        let Some(record) = read_record(&path) else {
            continue;
        };
        let image_bytes = directory_image_bytes(&path);
        conversations.push((path, record.updated_at, image_bytes));
    }
    conversations.sort_by(|left, right| right.1.cmp(&left.1));

    let mut count = 0usize;
    let mut total_images = 0u64;
    for (path, _, image_bytes) in conversations {
        count += 1;
        total_images = total_images.saturating_add(image_bytes);
        if count > ASK_ARCHIVE_LIMIT || total_images > MAX_ARCHIVE_IMAGE_BYTES {
            let _ = fs::remove_dir_all(&path);
        }
    }
}

fn directory_image_bytes(directory: &Path) -> u64 {
    let Ok(entries) = fs::read_dir(directory.join(IMAGES_DIR)) else {
        return 0;
    };
    entries
        .flatten()
        .filter_map(|entry| entry.metadata().ok())
        .filter(|metadata| metadata.is_file())
        .map(|metadata| metadata.len())
        .sum()
}

fn title_for(record: &AskConversation) -> String {
    let first_user = record
        .turns
        .iter()
        .find(|turn| turn.role == "user")
        .map(|turn| turn.content.trim())
        .unwrap_or_default();
    let title = if !first_user.is_empty() {
        first_user.chars().take(MAX_TITLE_CHARS).collect::<String>()
    } else if record
        .turns
        .iter()
        .any(|turn| turn.role == "user" && !turn.images.is_empty())
    {
        "图片对话".to_owned()
    } else {
        "问 AI 对话".to_owned()
    };
    title.trim().to_owned()
}

fn validated_id(id: &str) -> Option<&str> {
    (!id.is_empty()
        && id.len() <= 128
        && id.chars().all(|character| {
            character.is_ascii_alphanumeric() || character == '-' || character == '_'
        }))
    .then_some(id)
}

fn safe_file_name(file: &str) -> bool {
    !file.is_empty()
        && file.len() <= 128
        && !file.starts_with('.')
        && file.chars().all(|character| {
            character.is_ascii_alphanumeric() || matches!(character, '-' | '_' | '.')
        })
}

fn image_extension(media_type: &str) -> Option<&'static str> {
    match media_type {
        "image/jpeg" => Some("jpg"),
        "image/png" => Some("png"),
        "image/webp" => Some("webp"),
        _ => None,
    }
}

fn truncate_utf8(text: &str, max_bytes: usize) -> String {
    if text.len() <= max_bytes {
        return text.to_owned();
    }
    let mut end = max_bytes;
    while end > 0 && !text.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}\n…（已截断）", &text[..end])
}

#[cfg(test)]
mod tests {
    use super::*;

    fn image(name: &str) -> ChatImage {
        ChatImage {
            name: name.to_owned(),
            media_type: "image/jpeg".to_owned(),
            data: STANDARD.encode(b"jpeg-bytes"),
        }
    }

    fn conversation(id: &str, question: &str) -> AskConversation {
        AskConversation {
            id: id.to_owned(),
            title: String::new(),
            created_at: String::new(),
            updated_at: String::new(),
            provider_id: "openai-compatible".to_owned(),
            model_id: "model-1".to_owned(),
            action_id: "ask-ai".to_owned(),
            ask_system: "selection seed".to_owned(),
            source_text: "selected text".to_owned(),
            usage: None,
            custom_title: None,
            pinned: false,
            turns: vec![
                StoredAskTurn {
                    role: "user".to_owned(),
                    content: question.to_owned(),
                    images: Vec::new(),
                },
                StoredAskTurn {
                    role: "assistant".to_owned(),
                    content: "answer".to_owned(),
                    images: Vec::new(),
                },
            ],
        }
    }

    #[test]
    fn saves_lists_and_restores_text_and_images() {
        let directory = tempfile::tempdir().unwrap();
        let root = store_root(directory.path());
        let record = conversation("11111111-1111-1111-1111-111111111111", "看图说话");
        save(&root, record, &[vec![image("截图 1")], Vec::new()]).unwrap();

        let list = list(&root);
        assert_eq!(list.len(), 1);
        assert_eq!(list[0].title, "看图说话");
        assert_eq!(list[0].turn_count, 2);
        assert!(list[0].has_images);

        let (loaded, turns) = load_for_restore(&root, &list[0].id).unwrap();
        assert_eq!(loaded.turns.len(), 2);
        assert_eq!(turns[0].images.len(), 1);
        assert_eq!(turns[0].images[0].data, STANDARD.encode(b"jpeg-bytes"));
        assert!(turns[1].images.is_empty());
    }

    #[test]
    fn preserves_a_long_cjk_answer_below_the_store_cap() {
        let directory = tempfile::tempdir().unwrap();
        let root = store_root(directory.path());
        let id = "44444444-4444-4444-4444-444444444444";
        let long_answer = "中".repeat(100_000);
        let mut record = conversation(id, "长回答");
        record.turns[1].content = long_answer.clone();
        save(&root, record, &[Vec::new(), Vec::new()]).unwrap();

        let loaded = load_one(&root, id).unwrap();
        assert_eq!(loaded.turns[1].content, long_answer);
        assert!(!loaded.turns[1].content.contains("已截断"));
    }

    #[test]
    fn updates_keep_the_first_creation_time_and_reenforce_caps() {
        let directory = tempfile::tempdir().unwrap();
        let root = store_root(directory.path());
        let id = "22222222-2222-2222-2222-222222222222";
        save(&root, conversation(id, "第一问"), &[Vec::new(), Vec::new()]).unwrap();
        let first = load_one(&root, id).unwrap();

        let mut updated = conversation(id, "第一问");
        updated.created_at = "1999-01-01T00:00:00Z".to_owned();
        updated.turns[1].content = "x".repeat(MAX_TURN_TEXT_BYTES + 100);
        save(&root, updated, &[Vec::new(), Vec::new()]).unwrap();
        let second = load_one(&root, id).unwrap();

        assert_eq!(second.created_at, first.created_at);
        assert!(second.turns[1].content.ends_with("（已截断）"));
    }

    #[test]
    fn delete_and_clear_remove_images_too() {
        let directory = tempfile::tempdir().unwrap();
        let root = store_root(directory.path());
        let id = "33333333-3333-3333-3333-333333333333";
        save(
            &root,
            conversation(id, "删除我"),
            &[vec![image("截图 1")], Vec::new()],
        )
        .unwrap();
        assert!(root.join(id).join(IMAGES_DIR).exists());
        assert!(delete(&root, id).unwrap());
        assert!(load_one(&root, id).is_none());

        save(&root, conversation(id, "再保存"), &[Vec::new(), Vec::new()]).unwrap();
        clear(&root).unwrap();
        assert!(list(&root).is_empty());
    }

    #[test]
    fn a_failed_record_write_keeps_the_previous_record_and_images() {
        let directory = tempfile::tempdir().unwrap();
        let root = store_root(directory.path());
        let id = "99999999-9999-9999-9999-999999999999";
        save(
            &root,
            conversation(id, "第一问"),
            &[vec![image("截图 1")], Vec::new()],
        )
        .unwrap();
        let first = load_one(&root, id).unwrap();
        let old_file = first.turns[0].images[0].file.clone();
        let images = root.join(id).join(IMAGES_DIR);
        let old_bytes = fs::read(images.join(&old_file)).unwrap();

        // Block the atomic temp path so the record cannot be committed.
        fs::create_dir_all(root.join(id).join(format!("{RECORD_FILE}.next"))).unwrap();
        let mut second = conversation(id, "第二问");
        second.turns[1].content = "新答案".to_owned();
        let replacement = ChatImage {
            name: "截图 2".to_owned(),
            media_type: "image/jpeg".to_owned(),
            data: STANDARD.encode(b"another-jpeg"),
        };
        assert!(save(&root, second, &[vec![replacement], Vec::new()]).is_err());

        // The old record must still be the committed one, with its pixels.
        let still = load_one(&root, id).unwrap();
        assert_eq!(still.turns[0].content, "第一问");
        assert_eq!(still.turns[0].images[0].file, old_file);
        assert_eq!(fs::read(images.join(&old_file)).unwrap(), old_bytes);
        // The abandoned generation was cleaned up instead of lingering.
        assert_eq!(fs::read_dir(&images).unwrap().count(), 1);
    }

    #[test]
    fn a_changed_image_lands_in_a_new_file_and_prunes_the_old_one() {
        let directory = tempfile::tempdir().unwrap();
        let root = store_root(directory.path());
        let id = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
        let images = root.join(id).join(IMAGES_DIR);
        save(
            &root,
            conversation(id, "换图"),
            &[vec![image("截图 1")], Vec::new()],
        )
        .unwrap();
        let old_file = load_one(&root, id).unwrap().turns[0].images[0].file.clone();

        let replacement = ChatImage {
            name: "截图 2".to_owned(),
            media_type: "image/png".to_owned(),
            data: STANDARD.encode(b"png-bytes"),
        };
        save(
            &root,
            conversation(id, "换图"),
            &[vec![replacement], Vec::new()],
        )
        .unwrap();
        let new_file = load_one(&root, id).unwrap().turns[0].images[0].file.clone();

        assert_ne!(new_file, old_file);
        assert!(new_file.ends_with(".png"));
        assert!(images.join(&new_file).exists());
        assert!(!images.join(&old_file).exists());
        assert_eq!(fs::read_dir(&images).unwrap().count(), 1);
        assert_eq!(
            fs::read(images.join(&new_file)).unwrap(),
            b"png-bytes".to_vec()
        );
    }

    #[test]
    fn unchanged_image_bytes_reuse_the_same_file() {
        let directory = tempfile::tempdir().unwrap();
        let root = store_root(directory.path());
        let id = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
        save(
            &root,
            conversation(id, "同一张图"),
            &[vec![image("截图 1")], Vec::new()],
        )
        .unwrap();
        let first_file = load_one(&root, id).unwrap().turns[0].images[0].file.clone();

        let mut updated = conversation(id, "同一张图");
        updated.turns[1].content = "更长的答案".to_owned();
        save(&root, updated, &[vec![image("截图 1")], Vec::new()]).unwrap();
        let second_file = load_one(&root, id).unwrap().turns[0].images[0].file.clone();

        assert_eq!(second_file, first_file);
        assert_eq!(
            fs::read_dir(root.join(id).join(IMAGES_DIR))
                .unwrap()
                .count(),
            1
        );
    }

    #[test]
    fn a_text_only_save_removes_stale_images() {
        let directory = tempfile::tempdir().unwrap();
        let root = store_root(directory.path());
        let id = "cccccccc-cccc-cccc-cccc-cccccccccccc";
        save(
            &root,
            conversation(id, "先有图"),
            &[vec![image("截图 1")], Vec::new()],
        )
        .unwrap();
        assert!(load_one(&root, id).unwrap().turns[0].images[0]
            .file
            .ends_with(".jpg"));

        save(&root, conversation(id, "后无图"), &[Vec::new(), Vec::new()]).unwrap();
        assert!(load_one(&root, id).unwrap().turns[0].images.is_empty());
        assert_eq!(
            fs::read_dir(root.join(id).join(IMAGES_DIR))
                .unwrap()
                .count(),
            0
        );
    }

    #[test]
    fn dropping_old_turns_does_not_shift_their_images() {
        let directory = tempfile::tempdir().unwrap();
        let root = store_root(directory.path());
        let id = "dddddddd-dddd-dddd-dddd-dddddddddddd";
        let mut record = conversation(id, "第一问");
        record.turns.clear();
        let mut turn_images = Vec::new();
        for index in 0..=MAX_TURNS {
            let role = if index % 2 == 0 { "user" } else { "assistant" };
            record.turns.push(StoredAskTurn {
                role: role.to_owned(),
                content: format!("turn-{index}"),
                images: Vec::new(),
            });
            if role == "user" {
                turn_images.push(vec![ChatImage {
                    name: format!("img-{index}"),
                    media_type: "image/jpeg".to_owned(),
                    data: STANDARD.encode(format!("bytes-{index}")),
                }]);
            } else {
                turn_images.push(Vec::new());
            }
        }
        save(&root, record, &turn_images).unwrap();

        let (_, turns) = load_for_restore(&root, id).unwrap();
        // One leading assistant turn was dropped, so the first user turn in
        // the stored record is index 2 and must carry img-2, not img-0.
        assert_eq!(turns.len(), MAX_TURNS);
        assert_eq!(turns[1].role, "user");
        assert_eq!(turns[1].images[0].name, "img-2");
        assert_eq!(turns[1].images[0].data, STANDARD.encode(b"bytes-2"));
    }

    #[test]
    fn eviction_archives_the_conversation_and_its_images() {
        let directory = tempfile::tempdir().unwrap();
        let root = store_root(directory.path());
        fs::create_dir_all(&root).unwrap();
        for (index, id) in ["a1", "a2", "a3", "a4"].iter().enumerate() {
            let mut record = conversation(id, &format!("问题{index}"));
            record.updated_at = format!("2026-01-0{}T00:00:00Z", index + 1);
            fs::create_dir_all(root.join(id).join(IMAGES_DIR)).unwrap();
            fs::write(root.join(id).join(IMAGES_DIR).join("turn-0-0.jpg"), b"img").unwrap();
            write_record(&root.join(id), &record).unwrap();
        }

        trim_store(&root, "a4");

        let archive = archive_root(directory.path());
        assert!(archive.join("a1").join(RECORD_FILE).exists());
        assert!(archive
            .join("a1")
            .join(IMAGES_DIR)
            .join("turn-0-0.jpg")
            .exists());
        assert!(!root.join("a1").exists());
        assert!(root.join("a2").exists());
        assert!(root.join("a4").exists());
        assert_eq!(list(&root).len(), 3);
    }

    #[test]
    fn delete_and_clear_also_purge_archived_copies() {
        let directory = tempfile::tempdir().unwrap();
        let root = store_root(directory.path());
        fs::create_dir_all(&root).unwrap();
        for (index, id) in ["b1", "b2", "b3", "b4"].iter().enumerate() {
            let mut record = conversation(id, &format!("问题{index}"));
            record.updated_at = format!("2026-01-0{}T00:00:00Z", index + 1);
            write_record(&root.join(id), &record).unwrap();
        }
        trim_store(&root, "b4");
        let archive = archive_root(directory.path());
        assert!(archive.join("b1").exists());

        // b1 is no longer listed, but deleting its id must not leave pixels in
        // the archive.
        assert!(!delete(&root, "b1").unwrap());
        assert!(!archive.join("b1").exists());

        save(&root, conversation("b5", "留下"), &[Vec::new(), Vec::new()]).unwrap();
        clear(&root).unwrap();
        assert!(!root.exists());
        assert!(!archive.exists());
    }

    #[test]
    fn archive_lists_and_deletes_one_entry_without_touching_live_records() {
        let directory = tempfile::tempdir().unwrap();
        let root = store_root(directory.path());
        fs::create_dir_all(&root).unwrap();
        for (index, id) in ["a1", "a2", "a3", "a4"].iter().enumerate() {
            let mut record = conversation(id, &format!("问题{index}"));
            record.updated_at = format!("2026-01-0{}T00:00:00Z", index + 1);
            write_record(&root.join(id), &record).unwrap();
        }
        trim_store(&root, "a4");
        // Keep a live record with the same id as an archived one: deleting the
        // archive copy must not delete the live one.
        write_record(&root.join("a1"), &conversation("a1", "重新开始")).unwrap();

        let archived = list_archive(&root);
        assert_eq!(archived.len(), 1);
        assert_eq!(archived[0].id, "a1");

        assert!(delete_archived(&root, "a1").unwrap());
        assert!(!delete_archived(&root, "a1").unwrap());
        assert!(!archive_root(directory.path()).join("a1").exists());
        assert!(root.join("a1").join(RECORD_FILE).exists());
    }

    #[test]
    fn restore_moves_an_archived_conversation_back_to_the_live_store() {
        let directory = tempfile::tempdir().unwrap();
        let root = store_root(directory.path());
        let id = "77777777-7777-7777-7777-777777777777";
        save(
            &root,
            conversation(id, "恢复我"),
            &[vec![image("截图 1")], Vec::new()],
        )
        .unwrap();
        archive_conversation(&root, id, &root.join(id)).unwrap();

        assert!(list(&root).is_empty());
        assert_eq!(list_archive(&root).len(), 1);

        restore_archived(&root, id).unwrap();

        assert!(list_archive(&root).is_empty());
        let restored = load_one(&root, id).unwrap();
        assert_eq!(restored.turns[0].content, "恢复我");
        assert!(!restored.turns[0].images.is_empty());
        assert!(!restored.updated_at.is_empty());
        assert!(restore_archived(&root, id).is_err());
    }

    #[test]
    fn rename_overrides_the_generated_title_and_keeps_the_turns() {
        let directory = tempfile::tempdir().unwrap();
        let root = store_root(directory.path());
        let id = "88888888-8888-8888-8888-888888888888";
        save(
            &root,
            conversation(id, "原来的问题"),
            &[Vec::new(), Vec::new()],
        )
        .unwrap();

        let renamed = rename(&root, id, "  新标题  ").unwrap();
        assert_eq!(renamed.title, "新标题");
        let record = load_one(&root, id).unwrap();
        assert_eq!(record.custom_title.as_deref(), Some("新标题"));
        assert_eq!(record.turns[0].content, "原来的问题");

        let cleared = rename(&root, id, "").unwrap();
        assert_eq!(cleared.title, "原来的问题");
        assert!(load_one(&root, id).unwrap().custom_title.is_none());
    }

    #[test]
    fn pinned_conversations_survive_the_live_store_trim() {
        let directory = tempfile::tempdir().unwrap();
        let root = store_root(directory.path());
        fs::create_dir_all(&root).unwrap();
        for index in 1..=5 {
            let id = format!("pin-{index}");
            let mut record = conversation(&id, &format!("问题{index}"));
            record.updated_at = format!("2026-01-0{index}T00:00:00Z");
            record.pinned = index == 1;
            write_record(&root.join(&id), &record).unwrap();
        }

        trim_store(&root, "pin-5");

        assert!(root.join("pin-1").exists());
        assert!(!root.join("pin-2").exists());
        assert!(root.join("pin-5").exists());
    }

    #[test]
    fn archive_is_capped_to_the_newest_entries() {
        let directory = tempfile::tempdir().unwrap();
        let root = store_root(directory.path());
        let archive = archive_root(directory.path());
        fs::create_dir_all(&archive).unwrap();
        for index in 1..=22 {
            let id = format!("arc-{index:02}");
            let mut record = conversation(&id, &format!("归档{index}"));
            record.updated_at = format!("2026-01-{index:02}T00:00:00Z");
            fs::create_dir_all(archive.join(&id)).unwrap();
            write_record(&archive.join(&id), &record).unwrap();
        }

        trim_archive(&root);

        let remaining = list_archive(&root);
        assert_eq!(remaining.len(), ASK_ARCHIVE_LIMIT);
        assert!(remaining.iter().all(|entry| entry.id != "arc-01"));
        assert!(remaining.iter().all(|entry| entry.id != "arc-02"));
        assert!(remaining.iter().any(|entry| entry.id == "arc-22"));
    }

    #[test]
    fn exports_one_conversation_with_markdown_and_images() {
        let directory = tempfile::tempdir().unwrap();
        let root = store_root(directory.path());
        let id = "44444444-4444-4444-4444-444444444444";
        save(
            &root,
            conversation(id, "导出我"),
            &[vec![image("截图 1")], Vec::new()],
        )
        .unwrap();

        let output = tempfile::tempdir().unwrap();
        let destination = output.path().join("single");
        let path = export_conversation(&root, id, &destination).unwrap();
        let stored = load_one(&root, id).unwrap();
        let file = stored.turns[0].images[0].file.clone();
        let markdown = fs::read_to_string(path.join("conversation.md")).unwrap();
        assert!(markdown.contains("# 导出我"));
        assert!(markdown.contains("## 你"));
        assert!(markdown.contains("## AI"));
        assert!(markdown.contains("answer"));
        assert!(markdown.contains(&format!("![截图 1](images/{file})")));
        assert!(destination.join(IMAGES_DIR).join(&file).exists());
    }

    #[test]
    fn exports_every_conversation_with_an_index() {
        let directory = tempfile::tempdir().unwrap();
        let root = store_root(directory.path());
        save(
            &root,
            conversation("55555555-5555-5555-5555-555555555555", "第一问"),
            &[Vec::new(), Vec::new()],
        )
        .unwrap();
        save(
            &root,
            conversation("66666666-6666-6666-6666-666666666666", "第二问"),
            &[Vec::new(), Vec::new()],
        )
        .unwrap();

        let output = tempfile::tempdir().unwrap();
        let destination = output.path().join("all");
        let (path, count) = export_all(&root, &destination).unwrap();
        assert_eq!(count, 2);
        let index = fs::read_to_string(path.join("index.md")).unwrap();
        assert_eq!(index.matches("conversation.md").count(), 2);
        assert_eq!(
            fs::read_dir(&path)
                .unwrap()
                .flatten()
                .filter(|entry| entry.file_type().is_ok_and(|kind| kind.is_dir()))
                .count(),
            2
        );
    }

    #[test]
    fn exports_archived_conversations_too() {
        let directory = tempfile::tempdir().unwrap();
        let root = store_root(directory.path());
        save(
            &root,
            conversation("77777777-7777-7777-7777-777777777777", "当前对话"),
            &[Vec::new(), Vec::new()],
        )
        .unwrap();
        save(
            &root,
            conversation("88888888-8888-8888-8888-888888888888", "归档对话"),
            &[Vec::new(), Vec::new()],
        )
        .unwrap();
        let archived_id = "88888888-8888-8888-8888-888888888888";
        archive_conversation(&root, archived_id, &root.join(archived_id)).unwrap();

        let output = tempfile::tempdir().unwrap();
        let destination = output.path().join("all");
        let (path, count) = export_all(&root, &destination).unwrap();
        assert_eq!(count, 2);
        let index = fs::read_to_string(path.join("index.md")).unwrap();
        assert!(index.contains("当前对话"));
        assert!(index.contains("归档对话"));
    }

    #[test]
    fn rejects_ids_that_could_escape_the_store_root() {
        let directory = tempfile::tempdir().unwrap();
        let root = store_root(directory.path());
        let mut record = conversation("../evil", "x");
        record.id = "../evil".to_owned();
        assert!(save(&root, record, &[Vec::new(), Vec::new()]).is_err());
        assert!(load_one(&root, "../evil").is_none());
    }
}
