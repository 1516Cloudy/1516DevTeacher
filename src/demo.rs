//! Short-lived workspaces are kept in a dedicated database, even when the
//! same DATA_DIR is used to switch between demo and self-hosted mode.
use crate::{Error, Request, Result};
use axum::http::StatusCode;
use rusqlite::Connection;

pub const LIFETIME: i64 = 24 * 60 * 60;

pub fn expire(db: &Connection, time: i64) -> Result<()> {
    let cutoff = time - LIFETIME;
    let expired: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM teams WHERE created_at <= ?)",
        [cutoff],
        |row| row.get(0),
    )?;
    if !expired {
        return Ok(());
    }
    // The caller holds a write transaction. Sessions and invites cascade.
    for sql in [
        "DELETE FROM events WHERE ticket IN (SELECT id FROM tickets WHERE team IN (SELECT id FROM teams WHERE created_at <= ?))",
        "DELETE FROM reminders WHERE ticket IN (SELECT id FROM tickets WHERE team IN (SELECT id FROM teams WHERE created_at <= ?))",
        "DELETE FROM tickets WHERE team IN (SELECT id FROM teams WHERE created_at <= ?)",
        "DELETE FROM drafts WHERE team IN (SELECT id FROM teams WHERE created_at <= ?)",
        "DELETE FROM versions WHERE team IN (SELECT id FROM teams WHERE created_at <= ?)",
        "DELETE FROM users WHERE team IN (SELECT id FROM teams WHERE created_at <= ?)",
        "DELETE FROM teams WHERE created_at <= ?",
    ] {
        db.execute(sql, [cutoff])?;
    }
    Ok(())
}

pub fn check_capacity(db: &Connection, request: &Request, team: i64) -> Result<()> {
    let (sql, maximum) = match request {
        Request::Create { .. } => ("SELECT COUNT(*) FROM tickets WHERE team=?", 200),
        Request::Publish { .. } => ("SELECT COUNT(*) FROM versions WHERE team=?", 50),
        Request::Invite => ("SELECT COUNT(*) FROM invites WHERE team=?", 20),
        _ => return Ok(()),
    };
    if db.query_row(sql, [team], |row| row.get::<_, i64>(0))? >= maximum {
        return Err(Error(
            StatusCode::TOO_MANY_REQUESTS,
            "已达到本工作区的演示上限".into(),
        ));
    }
    Ok(())
}
