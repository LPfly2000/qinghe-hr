// Additional fields are kept out of external v1 SELECT lists until explicitly exposed.
export function workflowSchema(db,exec){
  for(const [name,def] of [['exitDate',"TEXT NOT NULL DEFAULT ''"],['probationEnd',"TEXT NOT NULL DEFAULT ''"],['supervisorId','TEXT REFERENCES employees(id)']]){
   if(!db.all('PRAGMA table_info(employees)').some(c=>c.name===name))exec('ALTER TABLE employees ADD COLUMN '+name+' '+def)
  }
  exec(`
  CREATE TABLE IF NOT EXISTS business_settings(
    id TEXT PRIMARY KEY,value TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1,actor TEXT NOT NULL,updatedAt TEXT NOT NULL
  );
  CREATE TABLE IF NOT EXISTS request_flow(
    id TEXT PRIMARY KEY REFERENCES requests(id),submitterId TEXT REFERENCES employees(id),submitterName TEXT,
    route TEXT NOT NULL,stage TEXT NOT NULL,firstReviewerId TEXT REFERENCES employees(id),effect TEXT NOT NULL DEFAULT '',
    profile TEXT,effectiveAt TEXT,issue TEXT,leaveKind TEXT,leaveId TEXT,days INTEGER,updatedAt TEXT NOT NULL,version INTEGER NOT NULL DEFAULT 1
  );
  CREATE INDEX IF NOT EXISTS flow_effect ON request_flow(effect,id);
  CREATE INDEX IF NOT EXISTS flow_leave ON request_flow(leaveId,id);
  CREATE TABLE IF NOT EXISTS request_events(
    id TEXT PRIMARY KEY,requestId TEXT NOT NULL REFERENCES requests(id),action TEXT NOT NULL,
    actorId TEXT,actor TEXT NOT NULL,role TEXT,comment TEXT,createdAt TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS flow_event ON request_events(requestId,createdAt);
  CREATE TABLE IF NOT EXISTS employee_changes(
    id TEXT PRIMARY KEY,employeeId TEXT NOT NULL REFERENCES employees(id),requestId TEXT,actor TEXT NOT NULL,
    action TEXT NOT NULL,before TEXT,after TEXT NOT NULL,effectiveDate TEXT NOT NULL,createdAt TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS hr_employee_chg ON employee_changes(employeeId,effectiveDate);
  CREATE TABLE IF NOT EXISTS notices(
    id TEXT PRIMARY KEY,employeeId TEXT NOT NULL REFERENCES employees(id),kind TEXT NOT NULL,
    target TEXT NOT NULL,title TEXT NOT NULL,body TEXT NOT NULL,createdAt TEXT NOT NULL,seenAt TEXT
  );
  CREATE INDEX IF NOT EXISTS notices_recipient ON notices(employeeId,seenAt,createdAt DESC);
  CREATE TRIGGER IF NOT EXISTS flow_revision AFTER UPDATE ON request_flow WHEN OLD.version=NEW.version
    BEGIN UPDATE request_flow SET version=OLD.version+1 WHERE id=NEW.id; END;
  INSERT OR IGNORE INTO request_flow(id,route,stage,effect,updatedAt,days)
    SELECT id,CASE WHEN type IN ('请假','加班','补卡') THEN 'either' ELSE 'hr' END,
    CASE WHEN status<>'待审批' THEN 'done' WHEN type IN ('请假','加班','补卡') THEN 'either' ELSE 'hr' END,
    CASE WHEN status='已通过' THEN '历史已批' ELSE '' END, createdAt,
    CASE WHEN type='请假' THEN CAST(julianday(endDate)-julianday(startDate)+1 AS INTEGER) ELSE NULL END FROM requests;
  `)
}
