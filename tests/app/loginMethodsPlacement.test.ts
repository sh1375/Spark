import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildSecuritySettingsPatch } from '../../src/features/security-settings/utils/buildSecuritySettingsPatch.ts';
import type { SecuritySettings } from '../../src/features/security-settings/types/securitySettings.ts';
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

test('MFA section has all MFA controls, with independent safe patches and existing role gate',()=>{
 const portal=readFileSync('src/components/PortalConfigPage.tsx','utf8');
 const start=portal.indexOf("case 'authenticator_users':");
 const mfa=portal.slice(start,portal.indexOf("case 'security':",start));
 assert.ok(mfa.includes('section="mfa"'));
 assert.ok(mfa.includes('<SecurityAdminTotp'));
 const startLogin=portal.indexOf("case 'login_methods':");
 const login=portal.slice(startLogin,portal.indexOf("case 'server':",startLogin));
 assert.ok(login.includes('section="login"'));assert.ok(!login.includes('<SecurityAdminTotp'));
 assert.equal(canAccessConfigSection('authenticator_users',false,{config_view:true},false),false);
 assert.equal(canAccessConfigSection('authenticator_users',false,{config_view:true},true),true);
 const current={username_login:true,mfa_policy:'optional',allow_totp_mfa:true,custom_mfa_enabled:false,custom_mfa_allowed_factors:[]} as SecuritySettings;
 const draft={...current,username_login:false,mfa_policy:'required' as const,custom_mfa_enabled:true,custom_mfa_allowed_factors:['sms']};
 assert.deepEqual(buildSecuritySettingsPatch(current,draft,'login'),{username_login:false});
 assert.deepEqual(buildSecuritySettingsPatch(current,draft,'mfa'),{mfa_policy:'required',custom_mfa_enabled:true,custom_mfa_allowed_factors:['sms']});
});

test('Appearance and environment share one page but retain their original permission boundaries',()=>{
 const appearance={config_view:true,'config_platform.appearance':true};
 const environment={config_view:true,'config_platform.ui_settings':true};
 assert.equal(canAccessConfigSection('display_environment',false,appearance),true);
 assert.equal(canAccessConfigSection('display_environment',false,environment),true);
 assert.equal(canAccessConfigSection('display_environment',false,{config_view:true}),false);
 assert.equal(canAccessConfigSection('ui_settings',false,appearance),false);
 assert.equal(canAccessConfigSection('appearance',false,environment),false);
 const nav=readFileSync('src/components/PortalConfig/constants.ts','utf8');
 assert.match(nav,/key: 'display_environment', label: 'ظاهر و محیط کاربری'/);
 assert.doesNotMatch(nav,/key: 'appearance', label:/);
 assert.doesNotMatch(nav,/key: 'ui_settings', label:/);
 const portal=readFileSync('src/components/PortalConfigPage.tsx','utf8');
 const start=portal.indexOf("case 'display_environment':");
 const page=portal.slice(start,portal.indexOf("case 'regional':",start));
 assert.ok(page.includes("canAccessConfigSection('ui_settings'"));
 assert.ok(page.includes("canAccessConfigSection('appearance'"));
 assert.ok(page.includes('sidebar_default_collapsed')&&page.includes('logo_url')&&page.includes('splash_enabled'));
});
