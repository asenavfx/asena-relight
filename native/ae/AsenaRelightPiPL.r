#include "AEConfig.h"
#include "AE_EffectVers.h"

#ifndef AE_OS_WIN
	#include <AE_General.r>
#endif

/* Numbers must equal GlobalSetup in AsenaRelight.cpp; native/ae/flags.cpp prints them. */
resource 'PiPL' (16000) {
	{
		Kind { AEEffect },
		Name { "ASENA Relight" },
		Category { "ASENA" },
#ifdef AE_OS_WIN
    #if defined(AE_PROC_INTELx64)
		CodeWin64X86 {"EffectMain"},
    #elif defined(AE_PROC_ARM64)
		CodeWinARM64 {"EffectMain"},
    #endif
#elif defined(AE_OS_MAC)
		CodeMacIntel64 {"EffectMain"},
		CodeMacARM64 {"EffectMain"},
#endif
		AE_PiPL_Version { 2, 0 },
		AE_Effect_Spec_Version { PF_PLUG_IN_VERSION, PF_PLUG_IN_SUBVERS },
		AE_Effect_Version { 525825 },
		AE_Effect_Info_Flags { 0 },
		AE_Effect_Global_OutFlags { 33554432 },
		AE_Effect_Global_OutFlags_2 { 134222856 },
		AE_Effect_Match_Name { "ASENA Relight" },
		AE_Reserved_Info { 8 },
		AE_Effect_Support_URL { "https://asena.studio" }
	}
};
