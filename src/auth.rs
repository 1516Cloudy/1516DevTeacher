//! Team accounts. The caller wraps each request in a transaction so registration,
//! invite redemption and a change of supervisor cannot leave partial state.
use crate::{Error, Result};
use argon2::{Argon2, PasswordHash, PasswordHasher, PasswordVerifier, password_hash::SaltString};
use rusqlite::{Connection, OptionalExtension, Row, params};
use serde::Serialize;
use sha2::{Digest, Sha256};
use std::time::{SystemTime, UNIX_EPOCH};

const DAY: i64 = 86_400;
const INVALID_LOGIN: &str = "用户名或密码不正确";
const INVALID_SESSION: &str = "请先登录，或重新登录后再试";
const INVALID_INVITE: &str = "邀请码无效、已使用或已过期，请联系主管重新邀请";

#[derive(Clone, Serialize, Debug)]
pub struct User {
    pub id: i64,
    pub team: i64,
    pub name: String,
    pub admin: bool,
    pub team_name: String,
}

pub fn init(db: &Connection) -> Result<()> {
    db.execute_batch(include_str!("auth.sql"))?;
    Ok(())
}

fn now() -> Result<i64> {
    let elapsed = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_err(|_| Error::internal())?;
    Ok(elapsed.as_secs() as i64)
}

fn random_bytes<const N: usize>() -> Result<[u8; N]> {
    let mut bytes = [0; N];
    getrandom::getrandom(&mut bytes).map_err(|_| Error::internal())?;
    Ok(bytes)
}

fn token<const N: usize>() -> Result<String> {
    use std::fmt::Write;
    let mut value = String::with_capacity(N * 2);
    for byte in random_bytes::<N>()? {
        write!(value, "{byte:02x}").map_err(|_| Error::internal())?;
    }
    Ok(value)
}

fn digest(value: &str) -> [u8; 32] {
    Sha256::digest(value.as_bytes()).into()
}

fn password_hash(password: &str) -> Result<String> {
    let salt = SaltString::encode_b64(&random_bytes::<16>()?).map_err(|_| Error::internal())?;
    Argon2::default()
        .hash_password(password.as_bytes(), &salt)
        .map(|hash| hash.to_string())
        .map_err(|_| Error::internal())
}

fn new_session(db: &Connection, id: i64) -> Result<String> {
    let key = token::<32>()?;
    let time = now()?;
    db.execute("DELETE FROM sessions WHERE expires_at <= ?", [time])?;
    db.execute(
        "INSERT INTO sessions(token_hash,user_id,expires_at) VALUES (?,?,?)",
        params![digest(&key), id, time + 7 * DAY],
    )?;
    Ok(key)
}

fn valid_name(value: &str, max: usize) -> bool {
    !value.is_empty() && value.chars().count() <= max && !value.chars().any(char::is_control)
}

// Guests use the normal authorization and session flow. The random password
// is never returned, so knowing the displayed username cannot restore access.
pub fn guest(db: &Connection) -> Result<String> {
    let name = format!("访客-{}", token::<8>()?);
    register(db, &name, &token::<32>()?, "体验工作区", "")
}

pub fn register(
    db: &Connection,
    name: &str,
    password: &str,
    team_name: &str,
    invite: &str,
) -> Result<String> {
    let name = name.trim();
    let team_name = team_name.trim();
    let invite = invite.trim();
    let admin = invite.is_empty();
    if !valid_name(name, 32) {
        return Err(Error::bad("请填写 1 至 32 个字符的用户名"));
    }
    if !(8..=128).contains(&password.chars().count()) || password.trim().is_empty() {
        return Err(Error::bad("密码需为 8 至 128 个字符，不能全为空白"));
    }
    if admin && !valid_name(team_name, 60) {
        return Err(Error::bad("请填写 1 至 60 个字符的团队名称"));
    }
    if !admin && (invite.len() != 32 || !invite.bytes().all(|b| b.is_ascii_hexdigit())) {
        return Err(Error::bad(INVALID_INVITE));
    }
    if db.query_row(
        "SELECT EXISTS(SELECT 1 FROM users WHERE name=?)",
        [name],
        |row| row.get::<_, bool>(0),
    )? {
        return Err(Error::bad("用户名已被使用，请换一个用户名"));
    }
    let hash = password_hash(password)?;
    let team = if admin {
        db.execute("INSERT INTO teams(name) VALUES (?)", [team_name])?;
        db.last_insert_rowid()
    } else {
        // Claim the invitation and determine its team in a single write.
        db.query_row(
            "DELETE FROM invites WHERE token_hash=? AND expires_at>? RETURNING team",
            params![digest(&invite.to_ascii_lowercase()), now()?],
            |row| row.get(0),
        )
        .optional()?
        .ok_or_else(|| Error::bad(INVALID_INVITE))?
    };
    db.execute(
        "INSERT INTO users(team,name,admin,password_hash) VALUES (?,?,?,?)",
        params![team, name, admin, hash],
    )?;
    new_session(db, db.last_insert_rowid())
}

pub fn login(db: &Connection, name: &str, password: &str) -> Result<String> {
    let name = name.trim();
    if !valid_name(name, 32) || !(8..=128).contains(&password.chars().count()) {
        return Err(Error::auth(INVALID_LOGIN));
    }
    let account = db
        .query_row(
            "SELECT id,password_hash FROM users WHERE name=?",
            [name],
            |row| Ok((row.get::<_, i64>(0)?, row.get::<_, String>(1)?)),
        )
        .optional()?;
    let Some((id, hash)) = account else {
        // Unknown accounts still pay the cost of a password check.
        password_hash(password)?;
        return Err(Error::auth(INVALID_LOGIN));
    };
    let hash = PasswordHash::new(&hash).map_err(|_| Error::internal())?;
    Argon2::default()
        .verify_password(password.as_bytes(), &hash)
        .map_err(|_| Error::auth(INVALID_LOGIN))?;
    new_session(db, id)
}

fn read_user(row: &Row<'_>) -> rusqlite::Result<User> {
    Ok(User {
        id: row.get(0)?,
        team: row.get(1)?,
        name: row.get(2)?,
        admin: row.get(3)?,
        team_name: row.get(4)?,
    })
}

pub fn current(db: &Connection, token: &str) -> Result<User> {
    if token.len() != 64 {
        return Err(Error::auth(INVALID_SESSION));
    }
    db.query_row(
        "SELECT u.id,u.team,u.name,u.admin,t.name FROM sessions s
         JOIN users u ON u.id=s.user_id JOIN teams t ON t.id=u.team
         WHERE s.token_hash=? AND s.expires_at>?",
        params![digest(token), now()?],
        read_user,
    )
    .optional()?
    .ok_or_else(|| Error::auth(INVALID_SESSION))
}

pub fn logout(db: &Connection, token: &str) -> Result<()> {
    db.execute("DELETE FROM sessions WHERE token_hash=?", [digest(token)])?;
    Ok(())
}

fn require_admin(db: &Connection, user: &User) -> Result<()> {
    let is_admin: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM users WHERE id=? AND team=? AND admin=1)",
        [user.id, user.team],
        |row| row.get(0),
    )?;
    if !is_admin {
        return Err(Error::denied("只有团队主管可以执行此操作"));
    }
    Ok(())
}

pub fn invite(db: &Connection, user: &User) -> Result<String> {
    require_admin(db, user)?;
    let code = token::<16>()?;
    let time = now()?;
    db.execute("DELETE FROM invites WHERE expires_at <= ?", [time])?;
    db.execute(
        "INSERT INTO invites(token_hash,team,expires_at) VALUES (?,?,?)",
        params![digest(&code), user.team, time + DAY],
    )?;
    Ok(code)
}

pub fn handoff(db: &Connection, user: &User, target: i64) -> Result<()> {
    require_admin(db, user)?;
    let valid: bool = db.query_row(
        "SELECT EXISTS(SELECT 1 FROM users WHERE id=? AND team=? AND admin=0)",
        [target, user.team],
        |row| row.get(0),
    )?;
    if !valid {
        return Err(Error::bad("请选择本团队内另一位成员接任主管"));
    }
    db.execute(
        "UPDATE users SET admin=0 WHERE id=? AND team=?",
        [user.id, user.team],
    )?;
    db.execute(
        "UPDATE users SET admin=1 WHERE id=? AND team=?",
        [target, user.team],
    )?;
    // A former supervisor must not be able to admit new members using saved codes.
    db.execute("DELETE FROM invites WHERE team=?", [user.team])?;
    Ok(())
}

pub fn members(db: &Connection, user: &User) -> Result<Vec<User>> {
    let mut statement = db.prepare(
        "SELECT u.id,u.team,u.name,u.admin,t.name FROM users u
         JOIN teams t ON t.id=u.team JOIN users requester ON requester.team=u.team
         WHERE requester.id=? AND requester.team=? ORDER BY u.admin DESC,u.id",
    )?;
    let rows = statement.query_map([user.id, user.team], read_user)?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}

#[cfg(test)]
mod tests {
    use super::*;

    const PASSWORD: &str = "working-example-123";

    fn database() -> Result<Connection> {
        let db = Connection::open_in_memory()?;
        db.execute_batch("PRAGMA foreign_keys = ON")?;
        init(&db)?;
        Ok(db)
    }

    #[test]
    fn registration_and_independent_sessions() -> Result<()> {
        let db = database()?;
        assert!(register(&db, " ", PASSWORD, "售后", "").is_err());
        assert!(register(&db, "Amy", "123", "售后", "").is_err());
        assert!(register(&db, "Amy", PASSWORD, "", "").is_err());
        let original = register(&db, " Amy ", PASSWORD, "售后", "")?;
        init(&db)?;
        let admin = current(&db, &original)?;
        assert!(admin.admin);
        assert_eq!(admin.name, "Amy");
        assert_eq!(admin.team_name, "售后");
        assert!(register(&db, "amy", PASSWORD, "另一组", "").is_err());
        assert!(login(&db, "Amy", "wrong-password").is_err());
        assert!(login(&db, "unknown", PASSWORD).is_err());
        let second = login(&db, "amy", PASSWORD)?;
        assert_ne!(original, second);
        logout(&db, &original)?;
        assert!(current(&db, &original).is_err());
        assert_eq!(current(&db, &second)?.id, admin.id);
        db.execute("UPDATE sessions SET expires_at=?", [now()?])?;
        assert!(current(&db, &second).is_err());
        Ok(())
    }

    #[test]
    fn invitations_are_one_time_and_transactional() -> Result<()> {
        let mut db = database()?;
        let owner = register(&db, "主管", PASSWORD, "甲", "")?;
        let supervisor = current(&db, &owner)?;
        let expired = invite(&db, &supervisor)?;
        let expiry: i64 = db.query_row("SELECT expires_at FROM invites", [], |row| row.get(0))?;
        assert!((now()? + DAY - 5..=now()? + DAY).contains(&expiry));
        db.execute("UPDATE invites SET expires_at=?", [now()?])?;
        assert!(register(&db, "成员", PASSWORD, "", &expired).is_err());
        let code = invite(&db, &supervisor)?;
        assert!(register(&db, "主管", PASSWORD, "", &code).is_err());
        let tx = db.transaction()?;
        let cancelled = register(&tx, "成员", PASSWORD, "", &code)?;
        tx.rollback()?;
        assert!(current(&db, &cancelled).is_err());
        let key = register(&db, "成员", PASSWORD, "其他团队", &code)?;
        let member = current(&db, &key)?;
        assert_eq!(member.team, supervisor.team);
        assert!(!member.admin);
        assert!(invite(&db, &member).is_err());
        assert!(register(&db, "第二个成员", PASSWORD, "", &code).is_err());
        Ok(())
    }

    #[test]
    fn handoff_is_team_scoped_and_updates_existing_sessions() -> Result<()> {
        let db = database()?;
        let owner_token = register(&db, "主管", PASSWORD, "甲", "")?;
        let owner = current(&db, &owner_token)?;
        let outsider = current(&db, &register(&db, "另一主管", PASSWORD, "乙", "")?)?;
        let member_token = register(&db, "组员", PASSWORD, "", &invite(&db, &owner)?)?;
        let member = current(&db, &member_token)?;
        assert_eq!(members(&db, &member)?.len(), 2);
        assert_eq!(members(&db, &outsider)?.len(), 1);
        assert!(handoff(&db, &owner, outsider.id).is_err());
        assert!(handoff(&db, &owner, owner.id).is_err());
        assert!(handoff(&db, &member, member.id).is_err());
        let old_code = invite(&db, &owner)?;
        handoff(&db, &owner, member.id)?;
        assert!(!current(&db, &owner_token)?.admin);
        assert!(current(&db, &member_token)?.admin);
        assert!(invite(&db, &owner).is_err());
        assert!(register(&db, "新成员", PASSWORD, "", &old_code).is_err());
        assert_eq!(members(&db, &member)?.iter().filter(|u| u.admin).count(), 1);
        Ok(())
    }
}
