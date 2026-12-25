use crate::{Error, Result, auth::User};
use rusqlite::{Connection, OptionalExtension, params};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};

pub fn init(db: &Connection) -> Result<()> {
    db.execute_batch(include_str!("workflow.sql"))?;
    Ok(())
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Rules {
    pub title: String,
    pub field: String,
    pub receipt: bool,
    pub shared: bool,
    pub delegate: bool,
    pub hours: u32,
}
impl Default for Rules {
    fn default() -> Self {
        Self {
            title: "售后回访台".into(),
            field: "产品型号".into(),
            receipt: false,
            shared: false,
            delegate: false,
            hours: 48,
        }
    }
}
impl Rules {
    fn validate(&self) -> Result<()> {
        check(&self.title, 32)?;
        check(&self.field, 20)?;
        if !matches!(self.hours, 24 | 48) {
            return Err(Error::bad("首版支持 24 或 48 个自然小时，工作日历暂未支持"));
        }
        Ok(())
    }
    fn read(&self, team: i64, owner: i64, u: &User) -> bool {
        team == u.team && (u.admin || owner == u.id || self.shared)
    }
    fn transfer(&self, owner: i64, u: &User) -> bool {
        u.admin || (owner == u.id && self.delegate)
    }
    fn close(&self, status: &str) -> bool {
        status == "resolved" || (self.receipt && status == "received")
    }
}
fn check(s: &str, max: usize) -> Result<()> {
    if s.trim().is_empty() || s.chars().count() > max || s.chars().any(|c| c.is_control()) {
        return Err(Error::bad("请检查必填信息、长度和换行符"));
    }
    Ok(())
}
fn encode<T: Serialize>(s: &T) -> Result<String> {
    serde_json::to_string(s).map_err(|_| Error::internal())
}
fn decode<T: serde::de::DeserializeOwned>(s: &str) -> Result<T> {
    serde_json::from_str(s).map_err(|_| Error::internal())
}
fn admin(u: &User) -> Result<()> {
    if !u.admin {
        return Err(Error::denied("只有主管能修改应用"));
    }
    Ok(())
}
fn member(db: &Connection, team: i64, id: i64) -> Result<()> {
    if !db.query_row(
        "SELECT EXISTS(SELECT 1 FROM users WHERE team=? AND id=?)",
        (team, id),
        |r| r.get::<_, bool>(0),
    )? {
        return Err(Error::denied("该成员不可用"));
    }
    Ok(())
}
fn current(db: &Connection, team: i64) -> Result<(i64, Rules)> {
    let pair = db
        .query_row(
            "SELECT version,rules FROM versions WHERE team=? ORDER BY version DESC LIMIT 1",
            [team],
            |r| Ok((r.get::<_, i64>(0)?, r.get::<_, String>(1)?)),
        )
        .optional()?;
    match pair {
        Some((v, s)) => Ok((v, decode(&s)?)),
        None => Ok((0, Rules::default())),
    }
}

#[derive(Serialize, Debug)]
struct Ticket {
    id: i64,
    owner: i64,
    customer: String,
    subject: String,
    label: String,
    extra: String,
    status: String,
    created: i64,
    due: i64,
    fixed: bool,
    closed: bool,
    notified: bool,
    rev: i64,
    can_edit: bool,
    can_transfer: bool,
    can_close: bool,
}
fn tickets(db: &Connection, u: &User, rules: &Rules) -> Result<Vec<Ticket>> {
    let mut stmt=db.prepare("SELECT t.id,t.owner,t.customer,t.subject,t.label,t.extra,t.status,t.created,t.due,t.fixed,t.closed,n.ticket IS NOT NULL,t.rev FROM tickets t LEFT JOIN reminders n ON n.ticket=t.id WHERE t.team=? AND (? OR t.owner=?) ORDER BY t.closed,t.due,t.id")?;
    let rows = stmt.query_map(params![u.team, u.admin || rules.shared, u.id], |row| {
        let owner = row.get(1)?;
        let closed: bool = row.get(10)?;
        let status: String = row.get(6)?;
        let can_edit = !closed && (u.admin || u.id == owner);
        Ok(Ticket {
            id: row.get(0)?,
            owner,
            customer: row.get(2)?,
            subject: row.get(3)?,
            label: row.get(4)?,
            extra: row.get(5)?,
            created: row.get(7)?,
            due: row.get(8)?,
            fixed: row.get(9)?,
            closed,
            notified: row.get(11)?,
            rev: row.get(12)?,
            can_edit,
            can_transfer: !closed && rules.transfer(owner, u),
            can_close: can_edit && rules.close(&status),
            status,
        })
    })?;
    Ok(rows.collect::<rusqlite::Result<_>>()?)
}
fn find(db: &Connection, u: &User, id: i64, rules: &Rules) -> Result<Ticket> {
    tickets(db, u, rules)?
        .into_iter()
        .find(|t| t.id == id)
        .ok_or_else(|| Error::denied("无权查看此工单或工单不存在"))
}

pub fn tick(db: &Connection, now: i64) -> Result<()> {
    db.execute("INSERT OR IGNORE INTO reminders(ticket,issued) SELECT id,?1 FROM tickets WHERE closed=0 AND due<=?1",[now])?;
    Ok(())
}
fn log(db: &Connection, u: &User, id: i64, event: &str, now: i64) -> Result<()> {
    db.execute(
        "INSERT INTO events(ticket,actor,event,at) VALUES(?,?,?,?)",
        (id, u.id, event, now),
    )?;
    Ok(())
}
pub fn history(db: &Connection, u: &User, id: i64) -> Result<Value> {
    find(db, u, id, &current(db, u.team)?.1)?;
    events_for_visible_ticket(db, id)
}
fn events_for_visible_ticket(db: &Connection, id: i64) -> Result<Value> {
    let mut stmt=db.prepare("SELECT u.name,e.event,e.at FROM events e JOIN users u ON e.actor=u.id WHERE e.ticket=? ORDER BY e.id DESC")?;
    let rows=stmt.query_map([id],|r|Ok(json!({"name":r.get::<_,String>(0)?,"event":r.get::<_,String>(1)?,"at":r.get::<_,i64>(2)?})))?;
    Ok(json!(rows.collect::<rusqlite::Result<Vec<_>>>()?))
}
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct NewTicket {
    customer: String,
    subject: String,
    extra: String,
    owner: i64,
    due: Option<i64>,
    version: i64,
}
pub fn create(db: &Connection, u: &User, t: NewTicket, now: i64) -> Result<Value> {
    let (v, r) = current(db, u.team)?;
    if v == 0 || v != t.version {
        return Err(Error::bad("请先发布应用，或刷新查看最新版本"));
    }
    check(&t.customer, 64)?;
    check(&t.subject, 300)?;
    if !t.extra.is_empty() {
        check(&t.extra, 100)?
    }
    if !u.admin && t.owner != u.id {
        return Err(Error::denied("员工只能为自己登记工单"));
    }
    member(db, u.team, t.owner)?;
    let due = t.due.unwrap_or(now + i64::from(r.hours) * 3600);
    if !(1..=253402300799).contains(&due) {
        return Err(Error::bad("请检查回访日期"));
    }
    db.execute("INSERT INTO tickets(team,owner,customer,subject,label,extra,created,due,fixed) VALUES(?,?,?,?,?,?,?,?,?)",params![u.team,t.owner,t.customer.trim(),t.subject.trim(),r.field,t.extra.trim(),now,due,t.due.is_some()])?;
    let id = db.last_insert_rowid();
    log(db, u, id, &format!("登记工单 · 第 {v} 版"), now)?;
    tick(db, now)?;
    Ok(json!({"id":id}))
}
#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case", deny_unknown_fields)]
pub enum Change {
    Feedback { status: String },
    Transfer { owner: i64 },
    Close,
    Exception { reason: String },
    Reschedule { due: i64 },
}
pub fn change(
    db: &Connection,
    u: &User,
    id: i64,
    rev: i64,
    action: Change,
    now: i64,
) -> Result<Value> {
    let (v, r) = current(db, u.team)?;
    let t = find(db, u, id, &r)?;
    if !t.can_edit {
        return Err(Error::denied("该单只读或已结单"));
    }
    if t.rev != rev {
        return Err(Error::bad("同事刚刚更新了这张单，请刷新后重试"));
    }
    let event = match action {
        Change::Feedback { status } => {
            let msg = match status.as_str() {
                "waiting" => "等待回复",
                "received" => "收到了，还没试",
                "resolved" => "确认已解决",
                "broken" => "还是坏的，转回处理中",
                _ => return Err(Error::bad("请选择明确的反馈结果")),
            };
            db.execute("UPDATE tickets SET status=? WHERE id=?", (&status, id))?;
            msg.to_owned()
        }
        Change::Transfer { owner } => {
            if !t.can_transfer {
                return Err(Error::denied("请主管协助转交"));
            }
            member(db, u.team, owner)?;
            if t.owner == owner {
                return Err(Error::bad("请选择其他负责人"));
            }
            let name: String =
                db.query_row("SELECT name FROM users WHERE id=?", [owner], |r| r.get(0))?;
            db.execute("UPDATE tickets SET owner=? WHERE id=?", (owner, id))?;
            format!("转交给 {name}")
        }
        Change::Close => {
            if !t.can_close {
                return Err(Error::bad("客户反馈尚未满足结单规则，保留回访"));
            }
            db.execute("UPDATE tickets SET closed=1 WHERE id=?", [id])?;
            "按规则结单".into()
        }
        Change::Exception { reason } => {
            admin(u)?;
            check(&reason, 160)?;
            db.execute("UPDATE tickets SET closed=1 WHERE id=?", [id])?;
            format!("主管仅对此单例外结单 · {reason}")
        }
        Change::Reschedule { due } => {
            if !(now + 1..=253402300799).contains(&due) {
                return Err(Error::bad("请选择未来的时间"));
            }
            db.execute("UPDATE tickets SET due=?,fixed=1 WHERE id=?", (due, id))?;
            db.execute("DELETE FROM reminders WHERE ticket=?", [id])?;
            format!("重新约定回访时间 · UNIX {due}")
        }
    };
    db.execute("UPDATE tickets SET rev=rev+1 WHERE id=?", [id])?;
    log(db, u, id, &format!("{event} · 第 {v} 版"), now)?;
    Ok(json!({"id":id}))
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(deny_unknown_fields)]
pub struct Draft {
    pub rules: Rules,
    pub adjust: bool,
    pub base: i64,
}
fn employee() -> User {
    User {
        id: 1,
        team: 1,
        admin: false,
        name: "小周".into(),
        team_name: "演练".into(),
    }
}
fn cases(r: &Rules) -> [String; 7] {
    let answer = |x| {
        if x {
            "允许".to_string()
        } else {
            "拒绝".to_string()
        }
    };
    [
        answer(r.close("waiting")),
        answer(r.close("received")),
        answer(r.close("resolved")),
        answer(r.close("broken")),
        answer(r.read(1, 2, &employee())),
        answer(r.transfer(1, &employee())),
        format!("{} 小时", r.hours),
    ]
}
pub fn rehearse(r: &Rules) -> Result<Value> {
    r.validate()?;
    if r.read(2, 1, &employee())
        || r.read(
            2,
            2,
            &User {
                admin: true,
                ..employee()
            },
        )
        || r.transfer(2, &employee())
        || r.close("broken")
        || r.close("waiting")
        || !r.close("resolved")
    {
        return Err(Error::denied("安全演练未通过，禁止发布"));
    }
    Ok(json!(cases(r)))
}
pub fn save(db: &Connection, u: &User, d: &Draft) -> Result<Value> {
    admin(u)?;
    d.rules.validate()?;
    if d.base != current(db, u.team)?.0 {
        return Err(Error::bad("版本已更新，请刷新"));
    }
    db.execute(
        "INSERT OR REPLACE INTO drafts(team,draft) VALUES(?,?)",
        (u.team, encode(d)?),
    )?;
    Ok(json!({}))
}
fn move_due(t: &Ticket, d: &Draft) -> bool {
    d.adjust
        && !t.closed
        && !t.fixed
        && !t.notified
        && t.due != t.created + i64::from(d.rules.hours) * 3600
}
pub fn preview(db: &Connection, u: &User, d: &Draft) -> Result<Value> {
    admin(u)?;
    let (v, r) = current(db, u.team)?;
    if d.base != v {
        return Err(Error::bad("版本已更新，请重新演练"));
    }
    let after = rehearse(&d.rules)?;
    let mut impact = vec![];
    let list = tickets(db, u, &r)?;
    for t in &list {
        let mut changes = vec![];
        if move_due(t, d) {
            changes.push("调整提醒")
        }
        if !t.closed && t.can_close != d.rules.close(&t.status) {
            changes.push("结单条件变化")
        }
        if r.shared != d.rules.shared {
            changes.push("查看范围变化")
        }
        if !t.closed && r.delegate != d.rules.delegate {
            changes.push("转交权限变化")
        }
        if !changes.is_empty() {
            impact.push(json!({"id":t.id,"rev":t.rev,"changes":changes,"customer":t.customer}))
        }
    }
    let mut review = json!({"before":if v==0{Value::Null}else{json!(cases(&r))},"after":after,"impact":impact,"total":list.len(),"notified":list.iter().filter(|t| t.notified).count(),"unmodified":r==d.rules && v!=0 && impact.is_empty()});
    review["token"] = json!(format!(
        "{:x}",
        Sha256::digest(encode(&(u.team, u.id, d, &review))?.as_bytes())
    ));
    Ok(review)
}
pub fn publish(
    db: &Connection,
    u: &User,
    d: &Draft,
    token: &str,
    confirmed: &[String],
    now: i64,
) -> Result<Value> {
    let review = preview(db, u, d)?;
    if review["token"] != token || review["after"] != json!(confirmed) {
        return Err(Error::bad("请按最新影响清单重新确认每条样例"));
    }
    if review["unmodified"] == true {
        return Err(Error::bad("规则和在途提醒没有变化，无需重复发布"));
    }
    let v = d.base + 1;
    db.execute(
        "INSERT INTO versions(team,version,rules,review,approved_by,at) VALUES(?,?,?,?,?,?)",
        params![u.team, v, encode(&d.rules)?, encode(&review)?, u.id, now],
    )?;
    for t in tickets(db, u, &d.rules)? {
        if move_due(&t, d) {
            db.execute(
                "UPDATE tickets SET due=?,rev=rev+1 WHERE id=?",
                (t.created + i64::from(d.rules.hours) * 3600, t.id),
            )?;
            log(db, u, t.id, &format!("第 {v} 版调整回访提醒"), now)?;
        }
    }
    db.execute("DELETE FROM drafts WHERE team=?", [u.team])?;
    tick(db, now)?;
    Ok(json!({"version":v}))
}
pub fn state(db: &Connection, u: &User, now: i64) -> Result<Value> {
    let (v, r) = current(db, u.team)?;
    let mut versions = vec![];
    let mut saved = Value::Null;
    if u.admin {
        let mut rows=db.prepare("SELECT v.version,v.rules,u.name,v.at,v.review FROM versions v JOIN users u ON u.id=v.approved_by WHERE v.team=? ORDER BY v.version DESC")?;
        let mut it = rows.query([u.team])?;
        while let Some(row) = it.next()? {
            let review: Value = decode(&row.get::<_, String>(4)?)?;
            versions.push(json!({"version":row.get::<_,i64>(0)?,"rules":decode::<Rules>(&row.get::<_,String>(1)?)?,"by":row.get::<_,String>(2)?,"at":row.get::<_,i64>(3)?,"cases":review["after"]}));
        }
        if let Some(s) = db
            .query_row("SELECT draft FROM drafts WHERE team=?", [u.team], |row| {
                row.get::<_, String>(0)
            })
            .optional()?
        {
            saved = decode(&s)?
        }
    }
    Ok(
        json!({"user":u,"members":crate::auth::members(db,u)?,"version":v,"rules":r,"tickets":tickets(db,u,&r)?,"draft":saved,"versions":versions,"now":now}),
    )
}
fn cell(s: &str) -> String {
    if s.trim_start()
        .starts_with(['=', '+', '-', '@', '＝', '＋', '－', '＠'])
    {
        format!("'{s}")
    } else {
        s.into()
    }
}
pub fn export(db: &Connection, u: &User) -> Result<Vec<u8>> {
    let mut w = csv::Writer::from_writer(vec![0xef, 0xbb, 0xbf]);
    w.write_record([
        "单号",
        "客户代号",
        "问题",
        "负责人",
        "字段",
        "附加信息",
        "反馈",
        "已结单",
        "登记时间(Unix秒)",
        "约定回访(Unix秒)",
        "处理记录",
    ])
    .map_err(|_| Error::internal())?;
    let members = crate::auth::members(db, u)?;
    for t in tickets(db, u, &current(db, u.team)?.1)? {
        let owner = members
            .iter()
            .find(|m| m.id == t.owner)
            .ok_or_else(Error::internal)?;
        let status = match t.status.as_str() {
            "received" => "收到待试",
            "resolved" => "已解决",
            "broken" => "未解决",
            _ => "未回复",
        };
        let events = encode(&events_for_visible_ticket(db, t.id)?)?;
        w.write_record([
            t.id.to_string(),
            cell(&t.customer),
            cell(&t.subject),
            cell(&owner.name),
            cell(&t.label),
            cell(&t.extra),
            status.into(),
            if t.closed { "是".into() } else { "否".into() },
            t.created.to_string(),
            t.due.to_string(),
            events,
        ])
        .map_err(|_| Error::internal())?;
    }
    w.into_inner().map_err(|_| Error::internal())
}
