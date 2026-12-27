import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { canAccessConfigSection, CONFIG_SECTION_PERMISSION_KEYS } from '../../src/features/permissions/configPermissions.ts';

test('Login methods uses existing sensitive permission without granting additional access',()=>{
 const grants={config_view:true,'config_access.security':true};
 assert.equal(canAccessConfigSection('login_methods',false,grants,true),true);
 assert.equal(canAccessConfigSection('login_methods',false,{config_view:true,'config_users.org_structure':true},false),false);
 assert.equal(canAccessConfigSection('login_methods',false,undefined,false),false);
 assert.equal(CONFIG_SECTION_PERMISSION_KEYS.filter(k=>k==='config_access.security').length,1);
});
test('Login controls and SSO are in one access subsection, HR has no SSO panel',()=>{
 const read=(p:string)=>readFileSync(p,'utf8');
 const nav=read('src/components/PortalConfig/constants.ts');
 assert.match(nav,/key: 'access'[\s\S]*?key: 'login_methods', label: 'روش‌های ورود'/);
 const portal=read('src/components/PortalConfigPage.tsx');
 const security=portal.slice(portal.indexOf("case 'security':"),portal.indexOf("case 'login_methods':"));
 assert.ok(security.includes('AttachmentSecurity'));
 for(const name of ['BankSsoPanel','PhoneAuthCard','SecuritySettingsConsole','IdentityRepairCard'])assert.ok(!security.includes(name));
 const login=portal.slice(portal.indexOf("case 'login_methods':"),portal.indexOf("case 'server':"));
 for(const name of ['BankSsoPanel','PhoneAuthCard','SecuritySettingsConsole','IdentityRepairCard'])assert.ok(login.includes(name),name);
 assert.ok(login.includes('isSecurityAdmin && <BankSsoPanel'));
 const hr=read('src/components/OrgStructure/HrSsoConfigPanel.tsx');
 assert.ok(!hr.includes('BankSsoPanel'));assert.ok(!hr.includes("setActiveTab('sso')"));
 const sso=read('src/components/PortalConfig/BankSsoPanel.tsx');
 for(const id of ['spark-bank-issuer','spark-bank-client','spark-bank-secret','spark-bank-identity'])assert.ok(sso.includes(id));
 assert.ok(sso.includes('configTheme'));
 assert.ok(sso.includes('ذخیره بدون فعال‌سازی'));
 assert.ok(sso.includes('تست اتصال OIDC'));
});
