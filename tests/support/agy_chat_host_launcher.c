#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

int main(int argc, char** argv)
{
    if (argc == 2 && strcmp(argv[1], "--version") == 0) {
        puts("Antigravity 1.5.28");
        return 0;
    }
    if (argc != 2 || strcmp(argv[1], "acp") != 0) {
        fputs("The native ACP fixture requires the explicit acp command.\n", stderr);
        return 2;
    }
    char* node = getenv("AGY_CHAT_HOST_NODE");
    char* peer = getenv("AGY_CHAT_HOST_PEER");
    char* journal = getenv("AGY_CHAT_HOST_JOURNAL");
    if (!node || !peer || !journal) {
        fputs("The native ACP fixture has no configured peer.\n", stderr);
        return 2;
    }
    char* arguments[] = {node, peer, "--peer", journal, NULL};
    execv(node, arguments);
    perror("The native ACP fixture could not start its peer");
    return 1;
}
