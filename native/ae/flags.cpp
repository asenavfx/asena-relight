// Prints the PiPL numbers (version, out_flags, out_flags2) so AsenaRelightPiPL.r matches GlobalSetup exactly.
#include "AEConfig.h"
#include "AE_Effect.h"
#include <cstdio>
int main() {
  printf("%lu %lu %lu\n", (unsigned long)PF_VERSION(1, 0, 0, PF_Stage_RELEASE, 1), (unsigned long)PF_OutFlag_DEEP_COLOR_AWARE,
         (unsigned long)(PF_OutFlag2_PARAM_GROUP_START_COLLAPSED_FLAG | PF_OutFlag2_SUPPORTS_SMART_RENDER |
                         PF_OutFlag2_FLOAT_COLOR_AWARE | PF_OutFlag2_SUPPORTS_THREADED_RENDERING));
}
