// GRAFIK Ankiety 0.9 — tylko testowe zgłoszenia, bez publicznego odczytu.
// Wstaw identyfikatory trzech folderów na Dysku Google.
const ROLE_FOLDER_IDS = {
  pielegniarka: '1BhsrfEXgnuQbyIsrlvFBHJCuKqIwFJ-h',
  asystent: '1tuGCV42BXaFW89eHuBc08pwnkRhv-W2s',
  polozna: '1R-rQAtbzvgUrDgfGzfNEJ-usjGEXzmtA'
};
const STATUSES = ['available','limited','preferred','leave','unavailable','dayoff','work12h','morning','afternoon'];
function doPost(e) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) return reply({ok:false,error:'Serwer zajęty'});
  try {
    const raw = e && e.parameter && e.parameter.payload;
    if (!raw || raw.length > 1800000) throw new Error('Nieprawidłowy rozmiar zgłoszenia');
    const p = JSON.parse(raw);
    if (p.action === 'load') { const r = readRecord(p.token); return reply({ok:true, data:r.data, revision:r.revision}); }
    const employee = String(p.employee || '').trim().replace(/\s+/g,' ');
    const employment = String(p.employment || '');
    const role = String(p.role || '');
    if (!Object.prototype.hasOwnProperty.call(ROLE_FOLDER_IDS, role)) throw new Error('Nieprawidłowe stanowisko');
    const folderId = ROLE_FOLDER_IDS[role];
    if (!folderId || folderId.startsWith('WPISZ_')) throw new Error('Folder stanowiska nie został skonfigurowany');
    const month = String(p.month || '');
    const note = String(p.note || '');
    if (employee.length < 3 || employee.length > 100 || /[\r\n]/.test(employee)) throw new Error('Nieprawidłowe imię i nazwisko');
    if (!['etat','zlecenie'].includes(employment)) throw new Error('Nieprawidłowe zatrudnienie');
    if (!/^20\d{2}-(0[1-9]|1[0-2])$/.test(month)) throw new Error('Nieprawidłowy miesiąc');
    if (note.length > 500) throw new Error('Za długie uwagi');
    if (!Array.isArray(p.days) || p.days.length < 1 || p.days.length > 31) throw new Error('Nieprawidłowe dni');
    const seen = new Set();
    const rows = [['pracownik','rodzaj_zatrudnienia','miesiac','data','status','od','do','uwagi','stanowisko']];
    p.days.forEach(x => {
      const date = String(x.date || '');
      const status = String(x.status || '');
      const start = String(x.start || '');
      const end = String(x.end || '');
      if (!/^20\d{2}-\d{2}-\d{2}$/.test(date) || !date.startsWith(month+'-')) throw new Error('Nieprawidłowa data');
      const parsed = new Date(date+'T12:00:00Z');
      if (isNaN(parsed.getTime()) || parsed.toISOString().slice(0,10)!==date || seen.has(date)) throw new Error('Data powtórzona lub nieistniejąca');
      seen.add(date);
      if (!STATUSES.includes(status)) throw new Error('Nieprawidłowy status');
      if ((start && !/^([01]\d|2[0-3]):[0-5]\d$/.test(start)) || (end && !/^([01]\d|2[0-3]):[0-5]\d$/.test(end)) || (start && end && start >= end)) throw new Error('Nieprawidłowe godziny');
      if (employment==='etat' && (!['morning','afternoon','unavailable','preferred','work12h','dayoff','leave'].includes(status)||start||end)) throw new Error('Nieprawidłowy status lub godziny etatu');
      if (employment==='zlecenie' && !['available','limited','preferred','unavailable','leave'].includes(status)) throw new Error('Nieprawidłowy status zlecenia');
      if (status==='preferred' && parsed.getUTCDay()!==6) throw new Error('Preferowana sobota tylko w sobotę');
      if (status==='dayoff' && employment!=='etat') throw new Error('Wolne za święto tylko dla etatu');
      rows.push([employee,employment,month,date,status,start,end,note,role]);
    });
    const safe = employee.normalize('NFD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-zA-Z0-9_-]+/g,'_').slice(0,55);
    const data = {employee,employment,role,month,note,days:rows.slice(1).map(r=>({date:r[3],status:r[4],start:r[5],end:r[6]}))};
    const token = String(p.token || '');
    const old = token ? readRecord(token) : null;
    if (old && (old.revision !== p.revision || ['employee','employment','role','month'].some(k=>old.data[k]!==data[k]))) throw new Error('Wczytaj aktualną ankietę; dane podstawowe są niezmienne');
    if (month <= Utilities.formatDate(new Date(),'Europe/Warsaw','yyyy-MM')) throw new Error('Zbieranie ankiet na ten miesiąc jest zamknięte');
    const basename = 'GRAFIK_'+month+'_'+safe+'_'+Utilities.getUuid().slice(0,8);
    let blob;
    if (employment==='etat') {
      const encoded=String(p.imageBase64||'');
      if (!encoded || encoded.length>1600000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) throw new Error('Brak poprawnego PNG');
      const bytes=Utilities.base64Decode(encoded);
      if(bytes.length<100 || bytes.length>1200000 || bytes.slice(0,8).map(b=>b&255).join(',')!=='137,80,78,71,13,10,26,10') throw new Error('Nieprawidłowy PNG');
      blob=Utilities.newBlob(bytes,'image/png',basename+'.png');
    } else {
      const csv='\uFEFF'+rows.map(row=>row.map(csvCell).join(';')).join('\r\n');
      blob=Utilities.newBlob(csv,'text/csv',basename+'.csv');
    }
    const registry=registryFolder();
    const newToken=token || (Utilities.getUuid()+Utilities.getUuid()).replace(/-/g,'');
    let file;
    if(old) {
      file=DriveApp.getFileById(old.fileId);
      if(file.isTrashed()) throw new Error('Plik został usunięty');
      blob.setName(file.getName());
      Drive.Files.update({},old.fileId,blob);
    } else { file=DriveApp.getFolderById(folderId).createFile(blob); }
    const record={fileId:file.getId(),data,revision:old?old.revision+1:1,modified:new Date().toISOString()};
    if(old) old.recordFile.setContent(JSON.stringify(record));
    else { try { registry.createFile(tokenHash(newToken)+'.json',JSON.stringify(record),MimeType.PLAIN_TEXT); } catch(e) {file.setTrashed(true); throw e;} }
    return reply({ok:true,token:newToken,revision:record.revision});
  } catch(err) {
    console.error('Odrzucono zgłoszenie: '+err.message);
    return reply({ok:false,error:err.message});
  } finally { lock.releaseLock(); }
}
function csvCell(value) {
  let s=String(value==null?'':value);
  // Ochrona przed wykonaniem formuły po otwarciu CSV w arkuszu kalkulacyjnym.
  if (/^[\s]*[=+@-]/.test(s)) s="'"+s;
  return '"'+s.replace(/"/g,'""')+'"';
}

function reply(o){return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON);}
function setupRegistry(){const props=PropertiesService.getScriptProperties();if(!props.getProperty('REGISTRY_ID')) props.setProperty('REGISTRY_ID',DriveApp.createFolder('GRAFIK_rejestr_prywatny').getId());}
function registryFolder(){const id=PropertiesService.getScriptProperties().getProperty('REGISTRY_ID');if(!id)throw new Error('Administrator musi skonfigurować rejestr');return DriveApp.getFolderById(id);}
function tokenHash(t){return Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256,t).map(b=>('0'+(b&255).toString(16)).slice(-2)).join('');}
function readRecord(t){if(typeof t!=='string'||!/^[a-f0-9]{64}$/i.test(t))throw new Error('Nieprawidłowy kod edycji');const files=registryFolder().getFilesByName(tokenHash(t)+'.json');if(!files.hasNext())throw new Error('Nieprawidłowy kod edycji');const f=files.next();const r=JSON.parse(f.getBlob().getDataAsString());r.recordFile=f;return r;}
